/**
 * Clearing between households (R15): the release's QEDClearing, unmodified, deployed once on the shared chain by
 * deployMarket (deploy.ts) with tINR as its one asset. Members are households' passkey owner accounts.
 *
 * What a household does, each step through its own owner account and passkey unless said otherwise:
 *
 *   clearing-join   JOIN. One execute: QEDClearing.join(). The owner signs the clearing house's exact terms (the
 *                   contract's TERMS text, whose keccak256 the rail checks against the contract's TERMS before
 *                   anything is prepared): any netting that leaves its net position unchanged, creates no claim, and
 *                   is proven maximal on the chain may be applied to its debts without asking it again.
 *   clearing-claim  CREDITOR. Its passkey signs a claim (an EIP-191 message through ERC-1271: creditor, debtor, amount,
 *                   token, due date, memo, the clearing house, a unique id, how long it stands). No transaction: a claim
 *                   creates no debt.
 *   clearing-issue  DEBTOR. Accepts a claim: one execute, QEDClearing.issue(creditor, amount, dueAt, memo), with memo =
 *                   the claim's hash. The contract records the CALLER as the debtor, so nobody can register a debt for
 *                   anyone else; the rail checks the creditor's signature on chain (isValidSignature) first, so the
 *                   debtor accepts exactly what the creditor claimed.
 *   clearing-net    ANYONE (a member asks; the rail's relayer sends; no approval, as the contract intends). QED reads
 *                   every open obligation, computes the maximal netting and its dual certificate with the release's
 *                   certifying solver (vendor/agent/src/engine/netting.ts), checks it bit-exactly, and submits it.
 *                   The contract applies it only if it covers every open obligation at its current amount
 *                   (IncompleteSnapshot, NotOpen, StaleAmount), cuts none below zero (ExceedsObligation), changes no
 *                   member's net position (NetPositionChanged), and its total equals its dual bound
 *                   (NotProvablyMaximal). Nothing moves: debts are cancelled, not paid.
 *   clearing-pay    DEBTOR. Pays what remains of one obligation in full: one execute, the vault's withdraw of exactly
 *                   that amount (free funds only, as the vault enforces) to the owner account, approve the clearing
 *                   house for exactly it, QEDClearing.pay(id). The money reaches the creditor's owner account. The
 *                   rail refuses before sending if the obligation changed since the owner approved (a netting reduced
 *                   it), so a payment is never larger than what is owed.
 *   clearing-leave  A member with nothing open stops taking part: QED refuses new claims to or from it. The contract
 *                   has no exit, so a member with obligations open cannot leave: they stay owed and nettable.
 *
 * Authority (R7 D7): cancelling a debt is not income. A netting moves no token, and the authority ledger credits only
 * the proof escrow's settlements into a vault (authority-ledger.ts), so nothing here can add to an agent's budget. A
 * claim between workspaces that share a member or a key, or of a workspace on itself, is refused before anything is
 * signed (and the contract refuses SelfObligation).
 *
 * Isolation: a household sees its own obligations, the claims addressed to it and the nettings that changed its own
 * obligations, with the other side named by its owner account, as the escrow names counterparties. A workspace that
 * has not joined sees the terms and nothing else.
 *
 * This is NOT server/netting.ts: that is paper record-keeping between workspaces, on no chain. This is the contract's
 * proof-checked clearing, on the local test chain, with valueless test tokens.
 */
import { getAddress, hashMessage, keccak256, parseEventLogs, toHex, type Abi, type Address, type Hex } from "viem";
import type { OpResult, ProposalKind } from "../types.ts";
import { CHAIN_ID } from "./config.ts";
import type { OwnerAction } from "./keys.ts";
import type { PasskeyAccountOwner } from "./owner.ts";
import { RailError, type Ctx, type RailService } from "./service.ts";

/** The contract's TERMS, as text: QEDClearing.TERMS is its keccak256 (checked against the deployed contract). */
export const CLEARING_TERMS_TEXT = "QED Clearing v1: I consent to any netting that leaves my net position unchanged, creates no new claim, and is proven maximal on-chain.";
const ADDR = /^0x[0-9a-fA-F]{40}$/, HEX32 = /^0x[0-9a-fA-F]{64}$/, UINT = /^\d{1,39}$/;
const MAX_AMOUNT = (1n << 128n) - 1n;
/**
 * The wallet service's rations of what the contract caps for the whole installation (review F-1, F-2): the contract holds
 * at most 128 open obligations and 64 members, with no exit. A household may be party (debtor or creditor) to at most
 * PER_HOUSEHOLD open obligations, and a debt is at least one whole unit of the token. With open sign-up, enough colluding
 * households can still fill a fixed-size clearing house; the installation's switch (QED_SETTLE_UP) turns it off.
 */
export const CLEARING_LIMITS = { perHousehold: 8, maxOpen: 128, maxMembers: 64 } as const;
const bad = (m: string) => new RailError("invalid_params", m, 422);

/** A claim as the creditor signs it and the debtor accepts it. Amounts and times are decimal strings. */
export interface ClearingClaim {
  version: "qed-clearing-claim/v1";
  chainId: number;
  clearing: Address;
  token: Address;
  creditor: Address;
  debtor: Address;
  amount: string;
  dueAt: string;
  memo: string;
  claimId: Hex;
  validUntil: string;
}
const CLAIM_KEYS = ["version", "chainId", "clearing", "token", "creditor", "debtor", "amount", "dueAt", "memo", "claimId", "validUntil"] as const;

/** A netting with its certificate, as QEDClearing.net takes it (bigints as decimal strings in requests and records). */
export interface NettingIn { ids: bigint[]; amounts: bigint[]; x: bigint[]; potential: bigint[]; y: bigint[] }
type Onchain = { debtor: Address; creditor: Address; amount: bigint; dueAt: bigint; open: boolean; memo: Hex };

export interface ClearingObligationView {
  id: string; role: "debtor" | "creditor"; counterparty: Address; counterpartyWorkspace: string | null; original: string; outstanding: string; originalText: string; outstandingText: string;
  dueAt: string; dueTime: string; memo: string | null; memoHash: Hex; open: boolean; issued: { tx: Hex; block: string };
  paid: { tx: Hex; block: string; amount: string } | null; reductions: { round: string; cancelled: string; remaining: string; tx: Hex }[];
  wouldCancel: string | null; wouldRemain: string | null;
}

export function installClearing(rail: RailService) {
  const A = () => rail.v.abi;
  const ABI = () => A().QEDClearingAbi as unknown as Abi;
  const C = () => { const m = rail.host.market; if (!m?.clearing) throw new RailError("clearing_unavailable", "This rail has no clearing house: it runs only on the multi-tenant shared chain. Nothing was prepared.", 503); return getAddress(m.clearing); };
  const readC = (fn: string, args: unknown[] = []) => rail.read(C(), ABI(), fn, args) as Promise<any>;
  const owner = () => {
    if (rail.owner.kind !== "passkey-account" || !rail.host.market) throw new RailError("unsupported_proposal", "Clearing needs a workspace owned by a passkey account on the multi-tenant rail.", 422);
    return rail.owner as PasskeyAccountOwner;
  };
  const me = () => getAddress(rail.a.ownerAccount!);
  const action = (to: Address, contract: string, fn: string, args: unknown[]): OwnerAction => ({ to, contract, function: fn, args });
  const workspaceOf = (acct: Address) => rail.host.all().find((w) => w.a?.ownerAccount && getAddress(w.a.ownerAccount) === getAddress(acct));
  const isMember = async (acct: Address) => ((await readC("memberIndex", [acct])) as bigint) > 0n;
  const left = (acct: Address) => !!workspaceOf(acct)?.store.meta("clearing:left");
  const iso = (s: bigint | string | number) => new Date(Number(s) * 1000).toISOString();

  /** The clearing house's one asset. Read from the contract; a household whose treasury holds another token cannot take part. */
  let assetCache: { address: Address; symbol: string; decimals: number } | null = null;
  async function asset() {
    if (assetCache) return assetCache;
    const address = getAddress((await readC("asset")) as string);
    const [symbol, decimals] = await Promise.all([rail.read(address, A().TestTokenAbi, "symbol"), rail.read(address, A().TestTokenAbi, "decimals")]);
    assetCache = { address, symbol: String(symbol), decimals: Number(decimals) };
    return assetCache;
  }
  const amt = async (x: bigint | string) => { const a = await asset(); return `${rail.units(x, a.decimals)} ${a.symbol}`; };
  async function sameToken() {
    const a = await asset();
    if (!rail.a.asset || getAddress(rail.a.asset) !== a.address) throw new RailError("wrong_token", `The clearing house nets debts in ${a.symbol} only, one token, with no conversion; this household's treasury holds ${rail.asset.symbol}. Nothing was prepared.`, 422);
    return a;
  }
  /** Workspaces of one person: a member or key in common now or ever, or declared linked (the escrow's D7 principal set). */
  function samePrincipal(other: Address): boolean {
    const w = workspaceOf(other);
    if (!w) return false;
    const mine = new Set(rail.host.everSigners(rail.id).map((x) => x.toLowerCase()));
    if (rail.host.everSigners(w.id).some((x) => mine.has(x.toLowerCase()))) return true;
    const cfg = rail.host.d7ConfigOf(rail.id);
    const P = new Set((cfg?.principal ?? []).map((x: string) => x.toLowerCase()));
    return [w.a.ownerAccount, w.a.vault, w.a.reserve].filter(Boolean).some((x) => P.has(String(x).toLowerCase()));
  }
  /** Review F-3: has `acct` (another household's owner account) paid this household for work through the proof escrow? */
  async function paidForWork(acct: Address): Promise<boolean> {
    const m = rail.host.market;
    if (!m?.escrow) return false;
    const ev = (eventName: string, args: Record<string, unknown>) => rail.pub.getContractEvents({ address: m.escrow, abi: A().ProofEscrowAbi, eventName, args, fromBlock: fromBlock() } as never) as Promise<any[]>;
    const [opened, settled] = await Promise.all([ev("JobOpened", { client: acct }), ev("JobSettled", { payee: getAddress(rail.a.vault) })]);
    const ids = new Set(opened.map((o) => o.args.jobId.toString()));
    return settled.some((x) => ids.has(x.args.jobId.toString()));
  }
  // R15 re-review F-3b: only what is true: K1 nets per address, so the promise is about this household alone
  const PAID_BACK_WORDS = "This household has paid you for work. Paying it back here does not take away authority your agent already earned from that work; what you return to this household is set against this household's later payments for work, which count toward that authority only beyond it.";
  const authorityWords = "Cancelling a debt is not income: a netting moves no money, and the authority budget (R7 D7) counts only the proof escrow's settlements into the vault, so nothing in the clearing house adds to the agent's authority.";

  // ───────────── the claim: its text is what the creditor signs ─────────────
  async function claimMessage(c: ClearingClaim): Promise<string> {
    return [
      "QED clearing claim, version 1.",
      `Creditor: the owner account ${c.creditor}.`,
      `Debtor: the owner account ${c.debtor}.`,
      `Amount: ${await amt(c.amount)} (${c.amount} units of the token ${c.token}).`,
      `Due: ${iso(c.dueAt)}.`,
      `Memo: ${c.memo}`,
      `Clearing house: ${c.clearing} on chain ${c.chainId}. Claim ${c.claimId}. The debtor may accept it until ${iso(c.validUntil)}.`,
      "A claim creates no debt by itself: a debt exists only when the debtor's own passkey accepts it.",
    ].join("\n");
  }
  function parseClaim(raw: unknown): ClearingClaim {
    const c = raw as Record<string, unknown> | null;
    if (!c || typeof c !== "object" || Object.keys(c).length !== CLAIM_KEYS.length || CLAIM_KEYS.some((k) => !(k in c))) throw bad(`claim is the creditor's signed claim: { ${CLAIM_KEYS.join(", ")} }.`);
    if (c.version !== "qed-clearing-claim/v1") throw bad("claim.version is qed-clearing-claim/v1.");
    if (c.chainId !== CHAIN_ID) throw new RailError("wrong_chain", `This claim names chain ${String(c.chainId)}, not this one (${CHAIN_ID}). Nothing was prepared.`, 422);
    for (const k of ["clearing", "token", "creditor", "debtor"] as const) if (typeof c[k] !== "string" || !ADDR.test(c[k] as string)) throw bad(`claim.${k} is an address.`);
    for (const k of ["amount", "dueAt", "validUntil"] as const) if (typeof c[k] !== "string" || !UINT.test(c[k] as string)) throw bad(`claim.${k} is a whole number as a decimal string.`);
    if (typeof c.memo !== "string" || c.memo.length < 1 || c.memo.length > 120 || /[\u0000-\u001f\u007f]/.test(c.memo)) throw bad("claim.memo is 1 to 120 characters of text.");
    if (typeof c.claimId !== "string" || !HEX32.test(c.claimId)) throw bad("claim.claimId is 0x followed by 64 hexadecimal characters.");
    return { version: "qed-clearing-claim/v1", chainId: CHAIN_ID, clearing: getAddress(c.clearing as string), token: getAddress(c.token as string), creditor: getAddress(c.creditor as string), debtor: getAddress(c.debtor as string), amount: c.amount as string, dueAt: c.dueAt as string, memo: c.memo, claimId: (c.claimId as string).toLowerCase() as Hex, validUntil: c.validUntil as string };
  }
  const creditorSignatureValid = async (creditor: Address, hash: Hex, sig: Hex) => {
    const w = workspaceOf(creditor);
    if (!w || w.owner.kind !== "passkey-account") return false;
    try { return ((await rail.read(creditor, (w.owner as PasskeyAccountOwner).abi, "isValidSignature", [hash, sig])) as string).toLowerCase() === "0x1626ba7e"; } catch { return false; }
  };
  /** Was a claim already accepted? Its hash is the memo of the obligation its debtor issued. */
  async function issuedFor(debtor: Address, memo: Hex): Promise<{ id: string; tx: Hex } | null> {
    const ev = (await rail.pub.getContractEvents({ address: C(), abi: ABI(), eventName: "Issued", args: { debtor }, fromBlock: fromBlock() } as never)) as any[];
    const e = ev.find((x) => String(x.args.memo).toLowerCase() === memo.toLowerCase());
    return e ? { id: e.args.id.toString(), tx: e.transactionHash as Hex } : null;
  }
  const fromBlock = () => BigInt(rail.host.market?.deployBlock ?? "0");
  /** The counterparty checks every claim step makes, the same for the creditor and the debtor. */
  async function counterpartyChecks(other: Address, role: "debtor" | "creditor") {
    if (other === me()) throw new RailError("self_obligation", "A household cannot owe itself: the contract refuses it too (SelfObligation). Nothing was prepared.", 422);
    if (!workspaceOf(other)) throw new RailError(`unknown_${role}`, `The ${role} is not a household of this installation. QED's clearing is between this installation's households, each owned by its own passkeys. Nothing was prepared.`, 422);
    if (samePrincipal(other)) throw new RailError("same_principal", `This ${role} is another wallet of the same person (they share a passkey, a member or a declared link). A debt between one owner's wallets is not a debt to anyone else, and netting it would only cancel money with itself, so QED refuses it. Nothing was prepared.`, 422);
    // the debtor joins when it accepts; the creditor joined when it claimed
    if (role === "creditor" && !(await isMember(other))) throw new RailError("counterparty_not_member", `The ${role} has not joined the clearing house: an obligation can only be between members. Nothing was prepared.`, 409);
    if (left(me())) throw new RailError("member_left", "This household has left the clearing house. Nothing was prepared.", 409);
    if (left(other)) throw new RailError("member_left", `The ${role} has left the clearing house and takes no new obligations. Nothing was prepared.`, 409);
  }

  /**
   * Room in the clearing house for a new debt between `parties`, of whom `joining` join with it: a plain sentence with the
   * figures when there is none (review F-1, F-2), null when there is. Checked when the terms are prepared and again just
   * before anything is sent.
   */
  async function noRoom(parties: Address[], joining: Address[], amount: bigint | null): Promise<string | null> {
    const a = await asset();
    const unit = 10n ** BigInt(a.decimals);
    if (amount !== null && amount < unit) return `A debt in the clearing house is at least ${await amt(unit)}; this one is ${await amt(amount)}. Keep smaller amounts on paper. Nothing was prepared.`;
    const members = (await readC("memberCount")) as bigint;
    if (joining.length && members + BigInt(joining.length) > BigInt(CLEARING_LIMITS.maxMembers)) return `The clearing house already has ${members} of its ${CLEARING_LIMITS.maxMembers} households, a fixed limit, and the contract cannot give a place back, so ${joining.includes(me()) ? "this household" : "the other household"} cannot join it. Nothing was prepared.`;
    const { obs } = await snapshot();
    if (BigInt(obs.length) >= BigInt(CLEARING_LIMITS.maxOpen)) return `The clearing house holds ${obs.length} open debts, its limit of ${CLEARING_LIMITS.maxOpen} for the whole installation, so it takes no new debt until some are paid or netted. Nothing was prepared.`;
    for (const x of parties) {
      const n = obs.filter((o) => getAddress(o.debtor) === x || getAddress(o.creditor) === x).length;
      if (n >= CLEARING_LIMITS.perHousehold) return `${x === me() ? "This household is" : "The other household is"} already party to ${n} open debts in the clearing house; a household may be party to at most ${CLEARING_LIMITS.perHousehold} at once. Settle one first. Nothing was prepared.`;
    }
    return null;
  }
  const joinWords = "It also joins the clearing house, which this household has not done yet: you accept its rules exactly, and anyone may then apply a netting the contract checks to your debts without asking you again. The contract has no exit, and your place is not given back if you stop taking part.";

  // ───────────── JOIN ─────────────
  rail.proposers.set("clearing-join", async (p) => {
    owner();
    if (Object.keys(p).length) throw bad("clearing-join takes no parameters.");
    const a = await sameToken();
    const onchain = ((await readC("TERMS")) as string).toLowerCase();
    const termsHash = keccak256(toHex(CLEARING_TERMS_TEXT)).toLowerCase();
    if (onchain !== termsHash) throw new RailError("terms_mismatch", "The clearing house's TERMS on the chain are not the text QED would show you. Nothing was prepared.", 500);
    if (await isMember(me())) throw new RailError("already_member", "This household is already a member of the clearing house. Nothing was prepared.", 409);
    const full = await noRoom([], [me()], null);
    if (full) throw new RailError("clearing_full", full, 409);
    const terms = {
      kind: "clearing-join", chainId: CHAIN_ID, genesisId: rail.genesisId, clearing: C(), token: a, termsText: CLEARING_TERMS_TEXT, termsHash,
      actions: [action(C(), "QEDClearing", "join", [])],
      effect: `Joins the clearing house for debts in ${a.symbol} between this installation's households. By joining you accept its rules exactly: "${CLEARING_TERMS_TEXT}" Anyone may then apply a netting to debts you have accepted, without asking you again, but only one the contract checks: your net position stays the same, no debt is cut below zero or created, and no larger netting exists. Joining moves no money. The contract has no exit: while you have debts open, they stay owed.`,
      authority: authorityWords,
    };
    return { terms, summary: `Join the clearing house for ${a.symbol} debts between households. No money moves.`, allowed: true, checks: [], replaces: [] as ProposalKind[] };
  });
  rail.handlers.set("clearing-join", async (ctx): Promise<OpResult> => {
    if (await isMember(me())) { const summary = "This household was already a member of the clearing house. Nothing was sent."; rail.record(ctx, { kind: "clearing", title: summary, outcome: "no-action" }); return { outcome: "no-action", summary }; }
    const tx = await rail.ownerSend(ctx, 0, ABI());
    const ev = events(await receipt(tx.hash), "Joined").find((e) => getAddress(e.args.member) === me());
    if (!ev) throw new RailError("not_joined", `Transaction ${tx.hash} did not add this household to the clearing house. Inspect its receipt.`, 409);
    const summary = `Joined the clearing house as member ${Number(ev.args.index) + 1}, accepting its terms (${String(ev.args.terms).slice(0, 10)}…). No money moved.`;
    ctx.push({ key: "receipt", label: "QEDClearing.join mined", status: "ok", detail: `${summary} ${rail.ownerWords("the joining")}`, data: rail.txData(tx) });
    rail.store.appendDecision({ at: rail.iso(), kind: "clearing-join", jobId: ctx.jobId, verdict: "SENT", clock: ctx.clock, approval: ctx.approval, termsHash: ctx.proposal!.termsHash, record: { clearing: C(), member: me(), termsHash: ctx.terms.termsHash, tx: rail.txBrief(tx) } });
    rail.record(ctx, { kind: "clearing", title: summary, outcome: "executed", tx: rail.txBrief(tx) });
    return { outcome: "executed", summary, tx: rail.txBrief(tx), evidence: { member: me(), index: ev.args.index.toString(), terms: String(ev.args.terms) } };
  });
  rail.recoverers.set("clearing-join", (job) => rail.lookupSent(job, "owner:QEDClearing.join", "clearing", "Joined the clearing house"));

  // ───────────── CREDITOR: claim ─────────────
  rail.proposers.set("clearing-claim", async (p) => {
    owner();
    if (Object.keys(p).some((k) => !["debtor", "amount", "dueInDays", "memo", "validForDays"].includes(k))) throw bad("clearing-claim takes { debtor, amount, dueInDays, memo, validForDays? }.");
    if (typeof p.debtor !== "string" || !ADDR.test(p.debtor)) throw bad("debtor is the debtor household's owner account address.");
    const a = await sameToken();
    const debtor = getAddress(p.debtor);
    await counterpartyChecks(debtor, "debtor");
    const amount = rail.raw(p.amount, "Amount", a.decimals);
    if (amount <= 0n || amount > 10n ** 9n) throw new RailError("invalid_amount", `A claim is more than 0 and at most ${await amt(10n ** 9n)}.`, 422);
    const joining = (await isMember(me())) ? [] : [me()];
    const full = await noRoom([me(), debtor], [...joining, ...((await isMember(debtor)) ? [] : [debtor])], amount);
    if (full) throw new RailError("clearing_limit", full, 409);
    const days = p.dueInDays, valid = p.validForDays === undefined ? 7 : p.validForDays;
    if (!Number.isInteger(days) || (days as number) < 0 || (days as number) > 365) throw bad("dueInDays is a whole number of days from 0 to 365.");
    if (!Number.isInteger(valid) || (valid as number) < 1 || (valid as number) > 30) throw bad("validForDays is a whole number of days from 1 to 30.");
    const memo = typeof p.memo === "string" ? p.memo.replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, 120) : "";
    if (!memo) throw bad("memo says what the debt is for, 1 to 120 characters.");
    const now = await rail.chainNow();
    const claim: ClearingClaim = { version: "qed-clearing-claim/v1", chainId: CHAIN_ID, clearing: C(), token: a.address, creditor: me(), debtor, amount: amount.toString(), dueAt: (now + BigInt(days as number) * 86_400n).toString(), memo, claimId: keccak256(toHex(`qed-clearing/${rail.genesisId}/${rail.id}/${rail.store.next("clearing-claim")}`)).toLowerCase() as Hex, validUntil: (now + BigInt(valid as number) * 86_400n).toString() };
    const message = await claimMessage(claim);
    const terms = {
      kind: "clearing-claim", chainId: CHAIN_ID, genesisId: rail.genesisId, clearing: C(), claim, claimHash: hashMessage(message).toLowerCase(), message,
      ...(joining.length ? { join: { termsText: CLEARING_TERMS_TEXT, termsHash: keccak256(toHex(CLEARING_TERMS_TEXT)).toLowerCase(), words: joinWords }, actions: [action(C(), "QEDClearing", "join", [])] } : {}),
      amount: rail.units(amount, a.decimals).replace(/,/g, ""), amountRaw: amount.toString(), dueTime: iso(claim.dueAt), validUntilTime: iso(claim.validUntil),
      // R15 re-review F-2b: the contract names only a member as creditor, and only this account can make itself one, so the
      // place is taken when the claim is signed, accepted or not (a held, pre-signed join could not be proved safe)
      ...(joining.length ? { firstClaim: "Signing this first request takes one of the clearing house's 64 places for good, whether or not anyone accepts it." } : {}),
      effect: `${joining.length ? "Signing this first request takes one of the clearing house's 64 places for good, whether or not anyone accepts it. " : ""}Your passkey signs this claim: that the household ${debtor.slice(0, 10)}… owes you ${await amt(amount)}, due ${iso(claim.dueAt)}, for "${memo}". Signing sends nothing and creates no debt: the debt exists only if that household's own passkey accepts this exact claim by ${iso(claim.validUntil)}. Once it does, a netting the contract checks may reduce it, and the rest is paid to your owner account by them.${joining.length ? ` ${joinWords}` : ""}`,
      authority: authorityWords,
    };
    return { terms, summary: `Claim ${await amt(amount)} from ${debtor.slice(0, 10)}… for "${memo}". Nothing is sent.`, allowed: true, checks: [], replaces: [] as ProposalKind[] };
  });
  rail.handlers.set("clearing-claim", async (ctx): Promise<OpResult> => {
    const t = ctx.terms, o = owner();
    if (hashMessage(await claimMessage(t.claim)).toLowerCase() !== String(t.claimHash).toLowerCase()) throw new RailError("approval_terms_mismatch", "The claim's text does not match its terms. Nothing was signed.", 409);
    let joinTx: any = null;
    if (Array.isArray(t.actions) && t.actions.length && !(await isMember(me()))) {
      const full = await noRoom([me()], [me()], null);
      if (full) { ctx.push({ key: "clearing", label: "Refused before sending", status: "refused", detail: full }); rail.record(ctx, { kind: "clearing", title: full, outcome: "refused" }); return { outcome: "refused", summary: full }; }
      joinTx = await rail.ownerSend(ctx, 0, ABI());
      ctx.push({ key: "receipt", label: "QEDClearing.join mined", status: "ok", detail: `This household joined the clearing house with its first claim, accepting its terms. ${rail.ownerWords("the joining")}`, data: rail.txData(joinTx) });
    }
    const { signature } = await o.signMessage(t, ctx.approval, ctx.window);
    if (!(await creditorSignatureValid(me(), t.claimHash, signature))) throw new RailError("claim_signature_invalid", "The owner account did not accept the passkey signature for this claim. Nothing was signed.", 409);
    rail.store.setMeta(`clearing:claim:${t.claimHash}`, { claim: t.claim, message: t.message, signature, at: rail.iso(), jobId: ctx.jobId });
    rail.store.appendDecision({ at: rail.iso(), kind: "clearing-claim", jobId: ctx.jobId, verdict: "SIGNED", clock: ctx.clock ?? (await rail.clock()), approval: ctx.approval, termsHash: ctx.proposal!.termsHash, record: { claim: t.claim, claimHash: t.claimHash } });
    ctx.push({ key: "owner", label: "Creditor signs the claim", status: "ok", detail: `Approval ${ctx.approval!.approvalId} binds these exact terms. The passkey signed the owner account's replay-safe hash of the claim's EIP-191 hash (ERC-1271), and the account accepts it on chain: the debtor's wallet checks exactly this before it lets its owner accept. Nothing was sent.`, data: { claimHash: t.claimHash } });
    const summary = `Signed a claim of ${await amt(t.amountRaw)} on ${String(t.claim.debtor).slice(0, 10)}… for "${t.claim.memo}"; it stands until ${t.validUntilTime}. No debt exists until they accept it. Nothing was sent.`;
    rail.record(ctx, { kind: "clearing", title: summary, outcome: "executed", ...(joinTx ? { tx: rail.txBrief(joinTx) } : {}) });
    return { outcome: "executed", summary, ...(joinTx ? { tx: rail.txBrief(joinTx) } : {}), evidence: { claim: t.claim, message: t.message, signature, claimHash: t.claimHash, joined: !!joinTx } };
  });
  rail.rerunnable.add("clearing-claim");

  // ───────────── DEBTOR: accept a claim, which issues the obligation ─────────────
  rail.proposers.set("clearing-issue", async (p) => {
    owner();
    if (Object.keys(p).some((k) => !["claim", "signature"].includes(k))) throw bad("clearing-issue takes { claim, signature }.");
    const c = parseClaim(p.claim);
    if (typeof p.signature !== "string" || !/^0x([0-9a-fA-F]{2}){64,8000}$/.test(p.signature)) throw bad("signature is the creditor's signature of the claim (hex).");
    if (c.clearing !== C()) throw new RailError("wrong_clearing", "This claim names another clearing house. Nothing was prepared.", 422);
    const a = await asset();
    // one token: the contract nets one asset, and QED never converts a debt into it
    if (c.token !== a.address) throw new RailError("wrong_token", `This claim is in another token (${c.token}). The clearing house nets debts in ${a.symbol} only, never across currencies and never by conversion. Nothing was prepared.`, 422);
    await sameToken();
    if (c.debtor !== me()) throw new RailError("not_the_debtor", "This claim names another household as the debtor: only the debtor's own passkey can accept a debt, and nobody can register one for someone else. Nothing was prepared.", 409);
    await counterpartyChecks(c.creditor, "creditor");
    const amount = BigInt(c.amount);
    if (amount <= 0n || amount > MAX_AMOUNT) throw new RailError("invalid_amount", "A claim's amount is more than 0. Nothing was prepared.", 422);
    const now = await rail.chainNow();
    if (BigInt(c.validUntil) < now) throw new RailError("claim_expired", `This claim stood until ${iso(c.validUntil)}; ask the creditor for a new one. Nothing was prepared.`, 409);
    const message = await claimMessage(c), claimHash = hashMessage(message).toLowerCase() as Hex;
    if (!(await creditorSignatureValid(c.creditor, claimHash, p.signature as Hex))) throw new RailError("claim_signature_invalid", "The creditor's owner account does not accept this signature for this claim: it was altered or signed by someone else. Nothing was prepared.", 409);
    const used = await issuedFor(me(), claimHash);
    if (used) throw new RailError("claim_used", `This claim was already accepted: obligation #${used.id}. Nothing was prepared.`, 409, { obligationId: used.id });
    const joining = (await isMember(me())) ? [] : [me()];
    const full = await noRoom([me(), c.creditor], joining, amount);
    if (full) throw new RailError("clearing_limit", full, 409);
    const open = (await readC("openCount")) as bigint, max = BigInt(CLEARING_LIMITS.maxOpen);
    const check = { id: "clearing-open", rule: "Open obligations in the clearing house (the contract holds at most 128 at once)", limit: max.toString(), used: open.toString(), remaining: (max - open).toString(), pass: open < max };
    const paidUs = await paidForWork(c.creditor);
    const terms = {
      kind: "clearing-issue", chainId: CHAIN_ID, genesisId: rail.genesisId, clearing: C(), claim: c, claimHash, message, signature: p.signature,
      creditor: c.creditor, token: a, amount: rail.units(amount, a.decimals).replace(/,/g, ""), amountRaw: amount.toString(), dueTime: iso(c.dueAt), memo: c.memo,
      actions: [...(joining.length ? [action(C(), "QEDClearing", "join", [])] : []), action(C(), "QEDClearing", "issue", [c.creditor, amount.toString(), c.dueAt, claimHash])],
      ...(joining.length ? { join: { termsText: CLEARING_TERMS_TEXT, termsHash: keccak256(toHex(CLEARING_TERMS_TEXT)).toLowerCase(), words: joinWords } } : {}),
      ...(paidUs ? { earnedAuthority: PAID_BACK_WORDS } : {}),
      effect: `${joining.length ? `${joinWords} ` : ""}${paidUs ? `${PAID_BACK_WORDS} ` : ""}Accepts that this household owes ${c.creditor.slice(0, 10)}… ${await amt(amount)}, due ${iso(c.dueAt)}, for "${c.memo}": exactly the claim they signed. One transaction of your owner account records the debt in the clearing house with you as the debtor; no money moves now. A netting the contract checks may reduce it later (never below zero, never changing what you owe overall); what remains you pay yourself, with your passkey, from your vault's free funds.`,
      authority: authorityWords,
    };
    return { terms, summary: `Accept that you owe ${c.creditor.slice(0, 10)}… ${await amt(amount)} for "${c.memo}". No money moves now.`, allowed: check.pass, checks: [check], replaces: [] as ProposalKind[] };
  });
  rail.handlers.set("clearing-issue", async (ctx): Promise<OpResult> => {
    const t = ctx.terms;
    const refuse = (summary: string): OpResult => { ctx.push({ key: "clearing", label: "Refused before sending", status: "refused", detail: summary }); rail.record(ctx, { kind: "clearing", title: summary, outcome: "refused" }); return { outcome: "refused", summary }; };
    const used = await issuedFor(me(), t.claimHash);
    if (used) return refuse(`This claim was already accepted as obligation #${used.id}. Nothing was sent.`);
    if (left(t.creditor)) return refuse("The creditor has left the clearing house since. Nothing was sent.");
    // review F-4: a claim past its time is refused however recently its acceptance was prepared
    const now = await rail.chainNow();
    if (BigInt(t.claim.validUntil) < now) return refuse(`This claim stood until ${iso(t.claim.validUntil)}, and the chain's time is now ${iso(now)}: it has lapsed, so it was not accepted. Ask the creditor for a new one. Nothing was sent.`);
    const full = await noRoom([me(), getAddress(t.creditor)], (await isMember(me())) ? [] : [me()], BigInt(t.amountRaw));
    if (full) return refuse(full);
    const tx = await rail.ownerSend(ctx, 0, ABI());
    const ev = events(await receipt(tx.hash), "Issued").find((e) => String(e.args.memo).toLowerCase() === String(t.claimHash).toLowerCase());
    if (!ev) throw new RailError("not_issued", `Transaction ${tx.hash} did not record the obligation. Inspect its receipt.`, 409);
    const ok = getAddress(ev.args.debtor) === me() && getAddress(ev.args.creditor) === getAddress(t.creditor) && BigInt(ev.args.amount) === BigInt(t.amountRaw) && BigInt(ev.args.dueAt) === BigInt(t.claim.dueAt);
    if (!ok) throw new RailError("issue_mismatch", `Transaction ${tx.hash} recorded an obligation that differs from the accepted claim. Inspect its receipt.`, 409);
    const id = ev.args.id.toString();
    const summary = `Accepted obligation #${id}: you owe ${String(t.creditor).slice(0, 10)}… ${await amt(t.amountRaw)}, due ${t.dueTime}, for "${t.memo}". No money moved.`;
    ctx.push({ key: "receipt", label: "QEDClearing.issue mined", status: "ok", detail: `${summary} The contract records the caller, this owner account, as the debtor. ${rail.ownerWords("the acceptance")}`, data: rail.txData(tx) });
    rail.store.appendDecision({ at: rail.iso(), kind: "clearing-issue", jobId: ctx.jobId, verdict: "SENT", clock: ctx.clock, approval: ctx.approval, termsHash: ctx.proposal!.termsHash, record: { obligationId: id, claimHash: t.claimHash, creditor: t.creditor, amount: t.amountRaw, tx: rail.txBrief(tx) } });
    rail.record(ctx, { kind: "clearing", title: summary, outcome: "executed", tx: rail.txBrief(tx) });
    note(t.creditor, `${me().slice(0, 10)}… accepted your claim for "${t.memo}": obligation #${id}, ${await amt(t.amountRaw)} owed to you.`, tx);
    return { outcome: "executed", summary, tx: rail.txBrief(tx), evidence: { obligationId: id, claimHash: t.claimHash, creditor: t.creditor, amount: t.amountRaw } };
  });
  rail.recoverers.set("clearing-issue", (job) => rail.lookupSent(job, "owner:QEDClearing.issue", "clearing", "Obligation accepted"));

  // ───────────── ANYONE: net (the rail's relayer; no approval) ─────────────
  /** Every open obligation, with member indices as the contract's potentials are indexed. */
  async function snapshot() {
    const [ids, obs] = (await readC("openObligations")) as [bigint[], Onchain[]];
    const members = ((await readC("allMembers")) as string[]).map((x) => getAddress(x));
    const index = new Map(members.map((m, i) => [m, i]));
    const list = ids.map((id, i) => ({ id, debtor: index.get(getAddress(obs[i]!.debtor))!, creditor: index.get(getAddress(obs[i]!.creditor))!, amount: BigInt(obs[i]!.amount) }));
    return { members, list, obs };
  }
  /** QED's netting of the current state: the release's certifying solver, then its bit-exact re-implementation of net()'s checks. */
  function certify(members: Address[], list: { id: bigint; debtor: number; creditor: number; amount: bigint }[]) {
    const N = rail.v.netting;
    const proof = N.solveNetting(members.length, list);
    const report = N.checkNetting(members.length, list, proof);
    const netting: NettingIn = { ids: list.map((o) => o.id), amounts: list.map((o) => o.amount), x: proof.x, potential: proof.potential, y: proof.y };
    return { netting, cleared: proof.cleared as bigint, bound: proof.bound as bigint, report };
  }
  const nettingOut = (n: NettingIn) => ({ ids: n.ids.map(String), amounts: n.amounts.map(String), x: n.x.map(String), potential: n.potential.map(String), y: n.y.map(String) });
  function nettingIn(raw: unknown): NettingIn {
    const r = raw as Record<string, unknown> | null;
    const keys = ["ids", "amounts", "x", "potential", "y"];
    if (!r || typeof r !== "object" || Object.keys(r).length !== keys.length || keys.some((k) => !Array.isArray(r[k]) || (r[k] as unknown[]).length > 200)) throw bad("netting is { ids, amounts, x, potential, y }: arrays of decimal strings, as QEDClearing.net takes them.");
    const big = (v: unknown, signed: boolean) => { if (typeof v !== "string" || !(signed ? /^-?\d{1,40}$/ : /^\d{1,40}$/).test(v)) throw bad("Every entry of a netting is a whole number as a decimal string."); return BigInt(v); };
    return { ids: (r.ids as unknown[]).map((v) => big(v, false)), amounts: (r.amounts as unknown[]).map((v) => big(v, false)), x: (r.x as unknown[]).map((v) => big(v, false)), potential: (r.potential as unknown[]).map((v) => big(v, true)), y: (r.y as unknown[]).map((v) => big(v, false)) };
  }
  /**
   * Validates POST /clearing/net before anything is stored: this household must be a member, and the request carries
   * nothing (review F-5). QED computes the netting itself, by one deterministic rule: the release's solver (minimum-mean
   * cycle cancelling, Karp's cycles, every open obligation in id order and every member in joining order). The contract
   * accepts ANY maximal netting from anyone, and every maximal netting leaves the same net positions; what differs between
   * them is who stays owed by whom. Through this wallet nobody chooses that.
   */
  async function netParams(body: unknown): Promise<Record<string, never>> {
    owner();
    const b = (body ?? {}) as Record<string, unknown>;
    if (typeof b !== "object" || Array.isArray(b) || Object.keys(b).length) throw bad("Net takes no parameters: QED computes the netting by its one rule, and the contract checks it.");
    if (!(await isMember(me()))) throw new RailError("not_a_member", "This household has not joined the clearing house. Nothing was started.", 404);
    return {};
  }
  rail.handlers.set("clearing-net", async (ctx): Promise<OpResult> => {
    const supplied: NettingIn | null = null;
    const before = await snapshot();
    const said = (outcome: "refused" | "no-action", label: string, summary: string, data?: Record<string, unknown>): OpResult => { ctx.push({ key: "clearing", label, status: outcome === "refused" ? "refused" : "info", detail: summary, ...(data ? { data } : {}) }); rail.record(ctx, { kind: "clearing", title: summary, outcome }); return { outcome, summary, ...(data ? { evidence: data } : {}) }; };
    let netting: NettingIn, computed: ReturnType<typeof certify> | null = null;
    if (supplied) netting = supplied;
    else {
      if (!before.list.length) return said("no-action", "Nothing to net", "The clearing house holds no open obligation. Nothing was sent.");
      computed = certify(before.members, before.list);
      if (computed.cleared === 0n) return said("no-action", "Nothing to net", `No debts in the clearing house form a cycle, so no netting can cancel anything: every one of the ${before.list.length} open obligations stays to be paid. Nothing was sent.`);
      if (!computed.report.ok) throw new RailError("certificate_invalid", `QED's own netting fails the contract's checks (${computed.report.violations.join("; ")}). Nothing was sent.`, 500);
      netting = computed.netting;
      ctx.push({ key: "certificate", label: "QED computes the netting and its certificate", status: "ok", detail: `Over all ${before.list.length} open obligations of ${before.members.length} members: ${await amt(computed.cleared)} can be cancelled, and the dual certificate's bound is the same ${await amt(computed.bound)}, so no larger netting exists. The release's checker (a bit-exact copy of the contract's) accepts it. The contract will check it again; QED is not trusted.`, data: { cleared: computed.cleared.toString(), bound: computed.bound.toString(), obligations: before.list.length, members: before.members.length } });
    }
    const posBefore = await readC("positions") as [string[], bigint[], bigint[]];
    const [grossBefore, roundsBefore] = await Promise.all([readC("grossOpen") as Promise<bigint>, readC("rounds") as Promise<bigint>]);
    let tx: any;
    try {
      tx = await rail.send(ctx, "relay:QEDClearing.net", rail.relayer!, C(), rail.v.chain.fn(ABI(), "net", [netting]));
    } catch (e) {
      if (e instanceof RailError && e.code === "preflight_reverted") {
        const d = e.details as { error: string; args: unknown[] };
        return said("refused", "The contract refused the netting", `The clearing house refused this netting: ${d.error}(${(d.args ?? []).map(String).join(", ")}). ${why(d.error)} Nothing was sent and no obligation changed.`, { error: d.error, args: (d.args ?? []).map(String) });
      }
      throw e;
    }
    const r = await receipt(tx.hash);
    const netted = events(r, "Netted")[0], reduced = events(r, "Reduced");
    if (!netted) throw new RailError("not_netted", `Transaction ${tx.hash} did not apply a netting. Inspect its receipt.`, 409);
    // reconcile to the unit: each obligation by its cancelled amount, the gross by the total, every net position unchanged
    const posAfter = await readC("positions") as [string[], bigint[], bigint[]];
    const cleared = BigInt(netted.args.cleared), round = netted.args.round.toString();
    const grossAfter = (await readC("grossOpen")) as bigint;
    const sameNets = posBefore[0].every((w, i) => getAddress(posAfter[0][i]!) === getAddress(w) && BigInt(posAfter[1][i]!) - BigInt(posAfter[2][i]!) === BigInt(posBefore[1][i]!) - BigInt(posBefore[2][i]!));
    const each = await Promise.all(netting.ids.map(async (id, i) => { const o = (await readC("getObligation", [id])) as Onchain; return BigInt(o.amount) === netting.amounts[i]! - netting.x[i]!; }));
    const reconciled = sameNets && each.every(Boolean) && grossAfter === grossBefore - cleared && cleared === netting.x.reduce((s, v) => s + v, 0n) && BigInt(round) === roundsBefore + 1n;
    const summary = `Netting round ${round}: cancelled ${await amt(cleared)} of debts across ${reduced.length} obligation${reduced.length === 1 ? "" : "s"}; ${await amt(grossAfter)} remains to be paid (was ${await amt(grossBefore)}). The contract checked that no net position changed, no debt went below zero, and no larger netting exists. No money moved.`;
    ctx.push({ key: "receipt", label: "QEDClearing.net mined", status: reconciled ? "ok" : "refused", detail: `${summary} Relayed by the rail (anyone may submit a netting the contract accepts), block ${tx.blockNumber}.${reconciled ? " Reconciled: every obligation fell by exactly its cancelled amount and every member's net position is unchanged." : " The chain's figures did not reconcile with the netting: inspect the receipt."}`, data: rail.txData(tx) });
    rail.store.appendDecision({ at: rail.iso(), kind: "clearing-net", jobId: ctx.jobId, verdict: "SENT", clock: ctx.clock, termsHash: null, record: { round, cleared: cleared.toString(), grossBefore: grossBefore.toString(), grossAfter: grossAfter.toString(), netting: nettingOut(netting), computedBy: computed ? "QED (release solver)" : "supplied", tx: rail.txBrief(tx) } });
    rail.record(ctx, { kind: "clearing", title: summary, outcome: "executed", tx: rail.txBrief(tx) });
    // every other member whose obligations changed gets the line and the receipt in its own records
    const touched = new Set<string>();
    for (const e of reduced) { const o = (await readC("getObligation", [e.args.id])) as Onchain; touched.add(getAddress(o.debtor)); touched.add(getAddress(o.creditor)); }
    for (const acct of touched) if (acct !== me()) note(acct as Address, `Netting round ${round} reduced your obligations in the clearing house (${await amt(cleared)} cancelled in all). No money moved.`, tx);
    return { outcome: "executed", summary, tx: rail.txBrief(tx), ...(reconciled ? {} : { doNotRetry: true }), evidence: { round, cleared: cleared.toString(), grossBefore: grossBefore.toString(), grossAfter: grossAfter.toString(), reconciled, netting: nettingOut(netting) } };
  });
  rail.recoverers.set("clearing-net", (job) => rail.lookupSent(job, "relay:QEDClearing.net", "clearing", "Netting applied"));
  function why(error: string): string {
    return ({
      NotProvablyMaximal: "Its total is below its own dual bound, so a larger netting exists: the contract applies only a provably maximal one.",
      NetPositionChanged: "It would change what a member owes or is owed overall: netting may only cancel debts around cycles.",
      ExceedsObligation: "It would cancel more than an obligation's amount, cutting it below zero.",
      StaleAmount: "An obligation's amount changed after this netting was computed: a netting must cover the current state.",
      IncompleteSnapshot: "The open obligations changed after this netting was computed (one was added, paid or cleared): a netting must cover every open obligation.",
      NotOpen: "It names an obligation that is no longer open.",
      IdsNotIncreasing: "Its obligations are not listed once each, in order.",
      DualInfeasible: "Its certificate does not satisfy the dual constraint for one obligation.",
      NothingToNet: "It cancels nothing.",
      LengthMismatch: "Its lists do not match the obligations and members.",
      ValueOutOfRange: "A figure of its certificate is out of the contract's range.",
    } as Record<string, string>)[error] ?? "";
  }

  // ───────────── DEBTOR: pay what remains ─────────────
  async function obligation(id: unknown) {
    if (typeof id !== "string" || !/^\d{1,12}$/.test(id) || id === "0") throw bad("An obligation is named by its number.");
    const o = (await readC("getObligation", [BigInt(id)])) as Onchain;
    if (!o.debtor || /^0x0+$/.test(o.debtor)) throw new RailError("unknown_obligation", "The clearing house holds no such obligation.", 404);
    return { ...o, debtor: getAddress(o.debtor), creditor: getAddress(o.creditor), amount: BigInt(o.amount) };
  }
  rail.proposers.set("clearing-pay", async (p) => {
    const o = owner();
    if (Object.keys(p).some((k) => k !== "obligationId")) throw bad("clearing-pay takes { obligationId }.");
    const ob = await obligation(p.obligationId);
    if (ob.debtor !== me() && ob.creditor !== me()) throw new RailError("unknown_obligation", "The clearing house holds no such obligation of this household.", 404);
    if (ob.debtor !== me()) throw new RailError("not_the_debtor", "Only the debtor pays an obligation, from its own vault. Nothing was prepared.", 409);
    if (!ob.open) throw new RailError("obligation_closed", "This obligation is already settled (paid, or cancelled in full by a netting). Nothing was prepared.", 409);
    if (await o.timeLockOn()) throw new RailError("time_locked", "This wallet's time-lock is on, so money leaves the vault only after the account's delay: an obligation cannot be paid from it in one step. Nothing was prepared.", 409);
    const a = await sameToken();
    const free = BigInt((await rail.snap(rail.a.vault)).freeBalance);
    const check = { id: "vault-free", rule: `Free ${a.symbol} in this treasury vault (ring-fenced money cannot be withdrawn)`, limit: free.toString(), used: null, remaining: free.toString(), pass: ob.amount <= free };
    const paidUs = await paidForWork(ob.creditor);
    const terms = {
      kind: "clearing-pay", chainId: CHAIN_ID, genesisId: rail.genesisId, clearing: C(), obligationId: String(p.obligationId), creditor: ob.creditor, token: a,
      amount: rail.units(ob.amount, a.decimals).replace(/,/g, ""), amountRaw: ob.amount.toString(), dueTime: iso(ob.dueAt),
      actions: [
        action(rail.a.vault, "QEDVault (treasury)", "withdraw", [me(), ob.amount.toString()]),
        action(a.address, rail.assetContract, "approve", [C(), ob.amount.toString()]),
        action(C(), "QEDClearing", "pay", [String(p.obligationId)]),
        // nothing is left behind: whatever the clearing house did not take, it may not take later
        action(a.address, rail.assetContract, "approve", [C(), "0"]),
      ],
      ...(paidUs ? { earnedAuthority: PAID_BACK_WORDS } : {}),
      effect: `${paidUs ? `${PAID_BACK_WORDS} ` : ""}One transaction of your owner account: ${await amt(ob.amount)} of the treasury vault's free funds go to your owner account, which lets the clearing house take exactly that and pays obligation #${String(p.obligationId)} in full to ${ob.creditor.slice(0, 10)}…'s owner account. If a netting changes this obligation before it is sent, nothing is sent and you are asked again. The batch ends by setting the clearing house's allowance back to zero.`,
      authority: "Paying a debt you accepted is your own payment, with your passkey, like funding an escrow job: the agent's mandate does not cover it and it takes nothing from the agent's authority budget. For the creditor it is not earnings (R7 D7 counts only the proof escrow's settlements).",
    };
    return { terms, summary: `Pay obligation #${String(p.obligationId)}: ${await amt(ob.amount)} to ${ob.creditor.slice(0, 10)}… from the treasury vault.`, allowed: check.pass, checks: [check], replaces: [] as ProposalKind[] };
  });
  rail.handlers.set("clearing-pay", async (ctx): Promise<OpResult> => {
    const t = ctx.terms, amount = BigInt(t.amountRaw);
    const refuse = (summary: string): OpResult => { ctx.push({ key: "clearing", label: "Refused before sending", status: "refused", detail: summary }); rail.record(ctx, { kind: "clearing", title: summary, outcome: "refused" }); return { outcome: "refused", summary }; };
    const ob = await obligation(t.obligationId);
    if (!ob.open) return refuse(`Obligation #${t.obligationId} was settled since you approved this payment (a netting cancelled it in full, or it was paid). Nothing was sent.`);
    if (ob.amount !== amount) return refuse(`Obligation #${t.obligationId} changed since you approved this payment: a netting reduced it from ${await amt(amount)} to ${await amt(ob.amount)}. Paying the old amount would take more than is owed, so nothing was sent. Approve a payment of ${await amt(ob.amount)} instead.`);
    const free = BigInt((await rail.snap(rail.a.vault)).freeBalance);
    if (amount > free) return refuse(`Refused before sending: the obligation is ${await amt(amount)} and the treasury vault has ${await amt(free)} of free funds. Nothing was sent.`);
    const a = await asset();
    const [v0, c0] = await Promise.all([rail.bal(a.address, rail.a.vault), rail.bal(a.address, t.creditor)]);
    const tx = await rail.ownerSend(ctx, 0, A().QEDVaultAbi);
    const paid = events(await receipt(tx.hash), "Paid").find((e) => e.args.id.toString() === String(t.obligationId));
    if (!paid) throw new RailError("not_paid", `Transaction ${tx.hash} did not pay the obligation. Inspect its receipt.`, 409);
    const [v1, c1, after, allowance] = await Promise.all([rail.bal(a.address, rail.a.vault), rail.bal(a.address, t.creditor), obligation(t.obligationId), rail.read(a.address, A().TestTokenAbi, "allowance", [me(), C()]) as Promise<bigint>]);
    // the debt could only have shrunk between the check above and the batch if a netting from outside this wallet service
    // landed in between (the rail's own nettings wait for the same writer): then the clearing house took less, the batch
    // still clears its allowance, and what it did not take is named here so the owner can deposit it back
    const left = amount - BigInt(paid.args.amount);
    const reconciled = v0 - v1 === amount && c1 - c0 === BigInt(paid.args.amount) && !after.open && allowance === 0n && left === 0n;
    if (left > 0n) ctx.push({ key: "leftover", label: "Less was owed than approved", status: "refused", detail: `A netting from outside this wallet service reduced the debt after it was checked: the clearing house took ${await amt(paid.args.amount)}, and ${await amt(left)} stays in your owner account, outside the vault. Deposit it back from the wallet. No allowance is left to the clearing house.` });
    const summary = `Paid obligation #${t.obligationId}: ${await amt(amount)} from the treasury vault to ${String(t.creditor).slice(0, 10)}…'s owner account. It is settled.`;
    ctx.push({ key: "receipt", label: "QEDClearing.pay mined", status: reconciled ? "ok" : "refused", detail: `${summary} ${rail.ownerWords("the withdrawal, the approval and the payment")}${reconciled ? " Reconciled: the vault fell and the creditor's account rose by exactly the amount." : " The balances did not reconcile: inspect the receipt."}`, data: rail.txData(tx) });
    rail.store.appendDecision({ at: rail.iso(), kind: "clearing-pay", jobId: ctx.jobId, verdict: "SENT", clock: ctx.clock, approval: ctx.approval, termsHash: ctx.proposal!.termsHash, record: { obligationId: t.obligationId, amount: t.amountRaw, creditor: t.creditor, reconciled, tx: rail.txBrief(tx) } });
    rail.record(ctx, { kind: "clearing", title: summary, outcome: "executed", tx: rail.txBrief(tx) });
    note(t.creditor, `${me().slice(0, 10)}… paid obligation #${t.obligationId}: ${await amt(amount)} reached your owner account.`, tx);
    return { outcome: "executed", summary, tx: rail.txBrief(tx), ...(reconciled ? {} : { doNotRetry: true }), evidence: { obligationId: t.obligationId, amount: t.amountRaw, paid: BigInt(paid.args.amount).toString(), creditor: t.creditor, reconciled, ...(left > 0n ? { leftover: left.toString(), unwind: { kind: "deposit", params: { amount: rail.units(left, a.decimals).replace(/,/g, "") } } } : {}) } };
  });
  rail.recoverers.set("clearing-pay", async (job) => (await rail.lookupSent(job, `owner:${rail.assetContract}.approve`, "clearing", "Obligation paid")) ?? rail.lookupSent(job, "owner:QEDClearing.pay", "clearing", "Obligation paid"));

  // ───────────── LEAVE ─────────────
  async function openOf(acct: Address) {
    const { obs } = await snapshot();
    const [ids] = (await readC("openObligations")) as [bigint[]];
    return ids.map((id, i) => ({ id: id.toString(), o: obs[i]! })).filter((x) => getAddress(x.o.debtor) === acct || getAddress(x.o.creditor) === acct);
  }
  rail.proposers.set("clearing-leave", async (p) => {
    owner();
    if (Object.keys(p).length) throw bad("clearing-leave takes no parameters.");
    if (!(await isMember(me()))) throw new RailError("not_a_member", "This household is not a member of the clearing house. Nothing was prepared.", 409);
    if (left(me())) throw new RailError("member_left", "This household has already left the clearing house. Nothing was prepared.", 409);
    const open = await openOf(me());
    if (open.length) throw new RailError("obligations_open", `This household still has ${open.length} open obligation${open.length === 1 ? "" : "s"} in the clearing house (#${open.map((x) => x.id).join(", #")}). The contract has no exit: debts stay owed, and nettable, until they are paid or cancelled. Settle them first. Nothing was prepared.`, 409, { open: open.map((x) => x.id) });
    const message = [`QED clearing: the owner account ${me()} leaves the clearing house ${C()} on chain ${CHAIN_ID}.`, "QED will refuse new claims to or from it. The contract keeps it as a member with nothing open; it has no exit."].join("\n");
    const terms = { kind: "clearing-leave", chainId: CHAIN_ID, genesisId: rail.genesisId, clearing: C(), message, effect: "Your passkey signs that this household stops taking part: QED refuses any new claim to or from it. Nothing is sent: the contract has no exit, and with nothing open its membership is inert." };
    return { terms, summary: "Leave the clearing house: no new claims to or from this household. Nothing is sent.", allowed: true, checks: [], replaces: [] as ProposalKind[] };
  });
  rail.handlers.set("clearing-leave", async (ctx): Promise<OpResult> => {
    const o = owner();
    const open = await openOf(me());
    if (open.length) { const summary = `Refused: this household has open obligations again (#${open.map((x) => x.id).join(", #")}). Nothing was signed.`; ctx.push({ key: "clearing", label: "Refused", status: "refused", detail: summary }); rail.record(ctx, { kind: "clearing", title: summary, outcome: "refused" }); return { outcome: "refused", summary }; }
    const { signature } = await o.signMessage(ctx.terms, ctx.approval, ctx.window);
    rail.store.setMeta("clearing:left", { at: rail.iso(), signature, message: ctx.terms.message });
    const summary = "Left the clearing house: QED takes no new claims to or from this household. Nothing was sent.";
    rail.store.appendDecision({ at: rail.iso(), kind: "clearing-leave", jobId: ctx.jobId, verdict: "SIGNED", clock: ctx.clock ?? (await rail.clock()), approval: ctx.approval, termsHash: ctx.proposal!.termsHash, record: { member: me() } });
    rail.record(ctx, { kind: "clearing", title: summary, outcome: "executed" });
    return { outcome: "executed", summary };
  });
  rail.rerunnable.add("clearing-leave");

  // ───────────── records shared with the other side, and chain reads ─────────────
  /** A line in another member's own records, with the receipt, for what changed its obligations. */
  function note(acct: Address, title: string, tx: any) {
    const w = workspaceOf(acct);
    if (!w || w.id === rail.id) return;
    try { w.saveReceipt(null, tx); w.store.appendHistory({ at: rail.iso(), kind: "clearing", title, outcome: "executed", tx: rail.txBrief(tx), jobId: null }); } catch { /* its records are its own; the chain holds the fact */ }
  }
  const receipt = (hash: Hex) => rail.pub.getTransactionReceipt({ hash });
  const events = (r: { logs: any[] }, eventName: string) => (parseEventLogs({ abi: ABI() as never, logs: r.logs, eventName } as never) as unknown as { address: Address; args: any }[]).filter((x) => getAddress(x.address) === C());

  /** This household's view: terms; and for a member its obligations, the claims for and by it, the nettings that changed its obligations, and what a netting would do now. */
  async function view() {
    rail.host.requireReady();
    owner();
    const a = await asset();
    const { obs } = await snapshot();
    const house = { members: Number(await readC("memberCount")), maxMembers: CLEARING_LIMITS.maxMembers, open: obs.length, maxOpen: CLEARING_LIMITS.maxOpen, perHousehold: CLEARING_LIMITS.perHousehold, mine: obs.filter((o) => getAddress(o.debtor) === me() || getAddress(o.creditor) === me()).length, minimum: (10n ** BigInt(a.decimals)).toString() };
    const base = { clearing: C(), token: a, terms: { text: CLEARING_TERMS_TEXT, hash: keccak256(toHex(CLEARING_TERMS_TEXT)) }, network: rail.host.networkLabel, account: me(), sameToken: !!rail.a.asset && getAddress(rail.a.asset) === a.address, house };
    // a household that has not joined sees the terms, the house's figures and the claims addressed to it (it joins by accepting one)
    if (!(await isMember(me()))) return { ...base, member: false, left: false, obligations: [] as ClearingObligationView[], nettings: [], claims: await claims(), totals: null, preview: null };
    const ev = (eventName: string, args: Record<string, unknown>) => rail.pub.getContractEvents({ address: C(), abi: ABI(), eventName, args, fromBlock: fromBlock() } as never) as Promise<any[]>;
    const [asDebtor, asCreditor] = await Promise.all([ev("Issued", { debtor: me() }), ev("Issued", { creditor: me() })]);
    const issued = [...asDebtor, ...asCreditor].sort((x, y) => Number(x.args.id - y.args.id));
    const snap = await snapshot();
    const plan = snap.list.length ? certify(snap.members, snap.list) : null;
    const memoText = (memo: Hex): string | null => {
      for (const w of [rail, ...rail.host.all()]) { const k = w.store.meta<{ claim: ClearingClaim }>(`clearing:claim:${memo.toLowerCase()}`); if (k) return k.claim.memo; }
      return null;
    };
    const obligations: ClearingObligationView[] = [];
    for (const e of issued) {
      const id = e.args.id as bigint;
      const o = (await readC("getObligation", [id])) as Onchain;
      const [red, pay] = await Promise.all([ev("Reduced", { id }), ev("Paid", { id })]);
      const at = snap.list.findIndex((x) => x.id === id);
      const x = plan && at >= 0 ? plan.netting.x[at]! : null;
      const debtor = getAddress(e.args.debtor) === me();
      obligations.push({
        id: id.toString(), role: debtor ? "debtor" : "creditor", counterparty: getAddress(debtor ? e.args.creditor : e.args.debtor), counterpartyWorkspace: workspaceOf(getAddress(debtor ? e.args.creditor : e.args.debtor))?.id ?? null, original: e.args.amount.toString(), outstanding: BigInt(o.amount).toString(),
        originalText: await amt(e.args.amount), outstandingText: await amt(o.amount), dueAt: e.args.dueAt.toString(), dueTime: iso(e.args.dueAt), memo: memoText(e.args.memo), memoHash: String(e.args.memo).toLowerCase() as Hex, open: o.open,
        issued: { tx: e.transactionHash, block: e.blockNumber.toString() }, paid: pay[0] ? { tx: pay[0].transactionHash, block: pay[0].blockNumber.toString(), amount: pay[0].args.amount.toString() } : null,
        reductions: red.map((r) => ({ round: r.args.round.toString(), cancelled: r.args.cancelled.toString(), remaining: r.args.remaining.toString(), tx: r.transactionHash as Hex })),
        wouldCancel: x === null ? null : x.toString(), wouldRemain: x === null ? null : (BigInt(o.amount) - x).toString(),
      });
    }
    // the nettings that changed this household's obligations: its own reductions, grouped by round
    const rounds = new Map<string, { round: string; tx: Hex; cancelledHere: bigint; obligations: string[] }>();
    for (const o of obligations) for (const r of o.reductions) { const g = rounds.get(r.round) ?? { round: r.round, tx: r.tx, cancelledHere: 0n, obligations: [] }; g.cancelledHere += BigInt(r.cancelled); g.obligations.push(o.id); rounds.set(r.round, g); }
    const nettings = [...rounds.values()].sort((x, y) => Number(y.round) - Number(x.round)).map((g) => ({ ...g, cancelledHere: g.cancelledHere.toString(), cancelledHereText: "" }));
    for (const n of nettings) n.cancelledHereText = await amt(n.cancelledHere);
    const sum = (role: "debtor" | "creditor", k: "outstanding" | "wouldRemain") => obligations.filter((o) => o.role === role && o.open).reduce((s, o) => s + BigInt(o[k] ?? o.outstanding), 0n);
    const owe = sum("debtor", "outstanding"), owed = sum("creditor", "outstanding");
    const oweAfter = sum("debtor", "wouldRemain"), owedAfter = sum("creditor", "wouldRemain");
    const totals = { owe: owe.toString(), owed: owed.toString(), net: (owed - owe).toString(), oweText: await amt(owe), owedText: await amt(owed), netText: `${owed - owe < 0n ? "−" : ""}${await amt(owed - owe < 0n ? owe - owed : owed - owe)}` };
    const preview = { wouldCancel: (owe - oweAfter + owed - owedAfter).toString(), wouldCancelText: await amt(owe - oweAfter + owed - owedAfter), oweAfter: oweAfter.toString(), owedAfter: owedAfter.toString(), oweAfterText: await amt(oweAfter), owedAfterText: await amt(owedAfter), anything: !!plan && plan.cleared > 0n };
    return { ...base, member: true, left: left(me()), obligations, nettings, claims: await claims(), totals, preview };
  }
  /** Claims signed by this household that wait for their debtor, and claims addressed to it that it has not accepted. */
  async function claims() {
    const now = await rail.chainNow();
    const live = async (k: { claim: ClearingClaim; message: string; signature: Hex }) => BigInt(k.claim.validUntil) >= now && !(await issuedFor(k.claim.debtor, hashMessage(k.message)));
    const view = async (k: { claim: ClearingClaim; message: string; signature: Hex }) => ({ claim: k.claim, signature: k.signature, creditorWorkspace: workspaceOf(k.claim.creditor)?.id ?? null, debtorWorkspace: workspaceOf(k.claim.debtor)?.id ?? null, claimHash: hashMessage(k.message).toLowerCase(), amountText: await amt(k.claim.amount), dueTime: iso(k.claim.dueAt), validUntilTime: iso(k.claim.validUntil) });
    const incoming = [], outgoing = [];
    for (const w of rail.host.all()) {
      for (const key of w.store.metaKeys?.("clearing:claim:") ?? []) {
        const k = w.store.meta<{ claim: ClearingClaim; message: string; signature: Hex }>(key);
        if (!k || !(await live(k))) continue;
        if (w.id === rail.id) outgoing.push(await view(k));
        else if (getAddress(k.claim.debtor) === me()) incoming.push(await view(k));
      }
    }
    return { incoming, outgoing };
  }

  return { view, netParams, snapshot, certify, claims, nettingOut };
}
