/**
 * R13 review fix F3 (iii). In the container the supervisor, and the wallet service it starts, hold CAP_SETUID and
 * CAP_SETGID (ambient, the bounding set reduced to those two, no new privileges: scripts/deploy/entrypoint.sh) for one
 * purpose only: the wallet service starts the co-signer as its own unprivileged user (cosigner-env.ts cosignerCommand).
 * Every other child (the API, the engine, the one-off commands, the local chains, an economy's agent) is started through
 * setpriv with its inheritable and ambient capabilities cleared, so that it holds none. Outside the container
 * (QED_COSIGNER_UID unset) a command is returned unchanged. No imports, so that a test reads exactly what is used.
 */
export function withoutCaps(file: string, args: string[], env: Record<string, string | undefined> = process.env): { file: string; args: string[] } {
  if (!env.QED_COSIGNER_UID) return { file, args };
  return { file: env.QED_SETPRIV || "/usr/bin/setpriv", args: ["--inh-caps=-all", "--ambient-caps=-all", "--", file, ...args] };
}

/**
 * R15 (docs/research/qed-systems-architect/20261128-r15-key-isolation.md): in the container the API and the engine run as
 * their own unprivileged user (QED_API_UID and QED_API_GID, set by scripts/deploy/entrypoint.sh), which can read no key:
 * not the key-encryption key, no keyring, not the wallet service's folder. Started through setpriv as that user with no
 * supplementary group, no capability and no new privileges. Unset (a checkout, or a host that starts the container as
 * one user): as withoutCaps. Never root, never half set.
 */
export function asApiUser(file: string, args: string[], env: Record<string, string | undefined> = process.env): { file: string; args: string[] } {
  const uid = env.QED_API_UID, gid = env.QED_API_GID;
  if (!uid && !gid) return withoutCaps(file, args, env);
  if (!/^[1-9]\d*$/.test(uid ?? "") || !/^[1-9]\d*$/.test(gid ?? "")) throw new Error("QED_API_UID and QED_API_GID must both be the numeric ids of an unprivileged user (not 0)");
  return { file: env.QED_SETPRIV || "/usr/bin/setpriv", args: [`--reuid=${uid}`, `--regid=${gid}`, "--clear-groups", "--inh-caps=-all", "--ambient-caps=-all", "--no-new-privs", "--", file, ...args] };
}
