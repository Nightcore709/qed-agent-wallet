/**
 * The compatibility functions (R17, ADR-4 decision 6, amendments A3 and A4): PostgreSQL functions with SQLite's names and
 * meanings, for the few places where one SQL text depends on them. They are PostgreSQL text, installed once per database by the
 * schema (server/pg-schema.ts). Each is `IMMUTABLE`, `PARALLEL SAFE` and free of side effects (A4: the statement classifier,
 * server/db-sql.ts PURE_FUNCTIONS, treats them as reads), and each has a property test against SQLite's own answer
 * (server/pg-compat.test.ts).
 *
 *   json_extract(doc, path)   TEXT. The simple paths in use: `$.a`, `$.a.b`, `$.a[2]`. Missing path and JSON null are NULL; a string is
 *                             itself; a boolean is '1' or '0' (SQLite returns the integers 1 and 0); an integer is its digits; a real is
 *                             SQLite's own spelling ('1000.0', '0.1'); an object or array is jsonb's text (SQLite minifies it, PostgreSQL
 *                             spaces it: only `IS NULL` and `IS NOT NULL` are meant to be asked of one). Malformed JSON is an error, as in SQLite.
 *                             A3, typed by value: SQLite's json_extract returns an INTEGER, a REAL or TEXT by what the JSON holds, and a
 *                             PostgreSQL function returns one type. So a comparison with a number is written with the type it means, valid on
 *                             both engines: CAST(json_extract(d, p) AS BIGINT) <= ?, CAST(... AS DOUBLE PRECISION), CAST(... AS TEXT). (BIGINT, not INTEGER: PostgreSQL's INTEGER is 32 bits; SQLite reads BIGINT as an integer too.) Comparing the bare
 *                             result with a bound number is refused by the engine's value contract (a number bound where the server inferred text).
 *   instr(x, y)               1-based position of y in x, 0 when absent, NULL if either is NULL (text; as SQLite's for text).
 *   zeroblob(n)               n zero bytes.
 *   hex(x)                    upper-case hexadecimal of a blob, or of a text's UTF-8 bytes.
 *   amount_sum(x)             the exact sum of amounts as canonical integer text, over bigint or text; NULL skipped; '0' for none; anything not
 *                             an amount makes the result a refusal text, as server/amount-sql.ts does and never an error.
 */
export const COMPAT_SQL = String.raw`
CREATE OR REPLACE FUNCTION json_extract(doc text, path text) RETURNS text LANGUAGE plpgsql IMMUTABLE PARALLEL SAFE SET extra_float_digits = 0 AS $f$
DECLARE
  j jsonb;
  steps text[] := ARRAY[]::text[];
  rest text;
  consumed text := '';
  m text[];
  v jsonb;
  t text;
  x float8;
BEGIN
  IF doc IS NULL OR path IS NULL THEN RETURN NULL; END IF;
  j := doc::jsonb;
  IF path = '$' THEN v := j;
  ELSE
    IF left(path, 1) <> '$' THEN RAISE EXCEPTION 'json_extract: a path starts with $ (%)', path USING ERRCODE = '22023'; END IF;
    rest := substr(path, 2);
    FOR m IN SELECT regexp_matches(rest, '(\.[A-Za-z_][A-Za-z0-9_]*|\[[0-9]+\])', 'g') LOOP
      consumed := consumed || m[1];
      steps := steps || regexp_replace(m[1], '^\.|^\[|\]$', '', 'g');
    END LOOP;
    IF consumed <> rest THEN RAISE EXCEPTION 'json_extract: only simple paths ($.a, $.a.b, $.a[2]) are supported (%)', path USING ERRCODE = '22023'; END IF;
    v := j #> steps;
  END IF;
  IF v IS NULL OR jsonb_typeof(v) = 'null' THEN RETURN NULL; END IF;
  CASE jsonb_typeof(v)
    WHEN 'string' THEN RETURN v #>> '{}';
    WHEN 'boolean' THEN RETURN CASE WHEN v = 'true'::jsonb THEN '1' ELSE '0' END;
    WHEN 'number' THEN
      t := v #>> '{}';
      IF t ~ '^-?[0-9]+$' AND t::numeric BETWEEN -9223372036854775808 AND 9223372036854775807 THEN RETURN t; END IF;
      -- a real, spelled as SQLite spells it: 15 significant digits when they read back as the same double (else refused: below); a whole value keeps one decimal
      -- the function's own SET extra_float_digits = 0 is in force here (restored on exit: CREATE FUNCTION, PostgreSQL 17): 15 significant digits, SQLite's %.15g
      x := t::float8;
      t := x::text;
      IF t::float8 <> x THEN
        -- 15 digits do not read back, so SQLite prints 17, and its 17th digit is its own arithmetic's (measured: it differs from the correctly rounded digit for some doubles): not reproducible, so refused
        RAISE EXCEPTION 'json_extract: a real that needs 17 digits is not supported (%)', t USING ERRCODE = '22003';
      END IF;
      -- SQLite's own text of a real with many digits depends on its approximate parser (measured: 999721387282.277 prints as 999721387282.27698): only a real of at most 12 significant digits is spelled here
      IF length(regexp_replace(regexp_replace(t, '[-.]', '', 'g'), '^0+|0+$', '', 'g')) > 12 THEN RAISE EXCEPTION 'json_extract: a real of more than 12 significant digits is not supported (%)', t USING ERRCODE = '22003'; END IF;
      IF t ~ '[eE]' THEN RAISE EXCEPTION 'json_extract: a number in exponent form is not supported (%)', t USING ERRCODE = '22003'; END IF;
      IF t !~ '\.' THEN t := t || '.0'; END IF;
      RETURN t;
    ELSE RETURN v::text;
  END CASE;
END $f$;

-- SQLite's catalogue as the code reads it (server/mode.ts lists the tables, server/ledger.ts asks whether a column exists): the same names and columns here
CREATE OR REPLACE VIEW sqlite_master AS
  SELECT 'table'::text AS type, c.relname::text AS name, c.relname::text AS tbl_name, NULL::text AS sql FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'r'
  UNION ALL SELECT 'index', i.relname::text, t.relname::text, NULL FROM pg_index x JOIN pg_class i ON i.oid = x.indexrelid JOIN pg_class t ON t.oid = x.indrelid WHERE t.relnamespace = 'public'::regnamespace
  UNION ALL SELECT 'trigger', g.tgname::text, t.relname::text, NULL FROM pg_trigger g JOIN pg_class t ON t.oid = g.tgrelid WHERE NOT g.tgisinternal AND t.relnamespace = 'public'::regnamespace AND g.tgname NOT LIKE '%_no_truncate';
CREATE OR REPLACE FUNCTION pragma_table_info(tbl text) RETURNS TABLE (cid integer, name text, type text, "notnull" integer, dflt_value text, pk integer) LANGUAGE sql STABLE PARALLEL SAFE AS $f$
  SELECT (a.attnum - 1)::integer, a.attname::text, upper(format_type(a.atttypid, a.atttypmod)), a.attnotnull::integer, pg_get_expr(d.adbin, d.adrelid),
         COALESCE((SELECT array_position(k.conkey, a.attnum) FROM pg_constraint k WHERE k.conrelid = a.attrelid AND k.contype = 'p'), 0)::integer
  FROM pg_attribute a LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
  WHERE a.attrelid = to_regclass(quote_ident(tbl))::oid AND a.attnum > 0 AND NOT a.attisdropped ORDER BY a.attnum $f$;
-- json_set(doc, path, value [, path, value]): the dotted paths the code writes ('$.a.b'), the value stored as the JSON type it has. One function for
-- each type a value is bound as; a value bound with no type is read as text.
-- A NULL value is stored as JSON null, the other keys kept, as SQLite's json_set does (R17 PG5: jsonb_set is strict, and its result was NULL).
CREATE OR REPLACE FUNCTION json_set_path(doc text, p text, v jsonb) RETURNS text LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $f$
  SELECT jsonb_set(doc::jsonb, string_to_array(regexp_replace(p, '^\$\.', ''), '.'), COALESCE(v, 'null'::jsonb), true)::text $f$;
-- json_remove(doc, path), one dotted path ('$.a.b'): the shared dialect names it (server/db-sql.ts PURE_FUNCTIONS) and PostgreSQL had none (R17 PG5).
CREATE OR REPLACE FUNCTION json_remove(doc text, p text) RETURNS text LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $f$
  SELECT (doc::jsonb #- string_to_array(regexp_replace(p, '^\$\.', ''), '.'))::text $f$;
CREATE OR REPLACE FUNCTION json_set(doc text, p text, v text) RETURNS text LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $f$ SELECT json_set_path(doc, p, to_jsonb(v)) $f$;
CREATE OR REPLACE FUNCTION json_set(doc text, p text, v bigint) RETURNS text LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $f$ SELECT json_set_path(doc, p, to_jsonb(v)) $f$;
CREATE OR REPLACE FUNCTION json_set(doc text, p text, v double precision) RETURNS text LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $f$ SELECT json_set_path(doc, p, to_jsonb(v)) $f$;
CREATE OR REPLACE FUNCTION json_set(doc text, p text, v boolean) RETURNS text LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $f$ SELECT json_set_path(doc, p, to_jsonb(v)) $f$;
CREATE OR REPLACE FUNCTION json_set(doc text, p1 text, v1 text, p2 text, v2 text) RETURNS text LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $f$ SELECT json_set_path(json_set_path(doc, p1, to_jsonb(v1)), p2, to_jsonb(v2)) $f$;
CREATE OR REPLACE FUNCTION json_set(doc text, p1 text, v1 text, p2 text, v2 bigint) RETURNS text LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $f$ SELECT json_set_path(json_set_path(doc, p1, to_jsonb(v1)), p2, to_jsonb(v2)) $f$;
CREATE OR REPLACE FUNCTION json_set(doc text, p1 text, v1 bigint, p2 text, v2 text) RETURNS text LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $f$ SELECT json_set_path(json_set_path(doc, p1, to_jsonb(v1)), p2, to_jsonb(v2)) $f$;
-- SQLite's two-argument max() and min() are scalar functions (NULL if either is NULL); in PostgreSQL max and min are aggregates of one argument, so these overloads cannot be confused with them
CREATE OR REPLACE FUNCTION max(a bigint, b bigint) RETURNS bigint LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $f$ SELECT CASE WHEN a IS NULL OR b IS NULL THEN NULL WHEN a >= b THEN a ELSE b END $f$;
CREATE OR REPLACE FUNCTION min(a bigint, b bigint) RETURNS bigint LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $f$ SELECT CASE WHEN a IS NULL OR b IS NULL THEN NULL WHEN a <= b THEN a ELSE b END $f$;
CREATE OR REPLACE FUNCTION max(a double precision, b double precision) RETURNS double precision LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $f$ SELECT CASE WHEN a IS NULL OR b IS NULL THEN NULL WHEN a >= b THEN a ELSE b END $f$;
CREATE OR REPLACE FUNCTION min(a double precision, b double precision) RETURNS double precision LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $f$ SELECT CASE WHEN a IS NULL OR b IS NULL THEN NULL WHEN a <= b THEN a ELSE b END $f$;
CREATE OR REPLACE FUNCTION instr(x text, y text) RETURNS integer LANGUAGE sql IMMUTABLE PARALLEL SAFE AS 'SELECT strpos(x, y)';
CREATE OR REPLACE FUNCTION zeroblob(n integer) RETURNS bytea LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $f$ SELECT decode(repeat('00', n), 'hex') $f$;
CREATE OR REPLACE FUNCTION hex(b bytea) RETURNS text LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $f$ SELECT upper(encode(b, 'hex')) $f$;
CREATE OR REPLACE FUNCTION hex(s text) RETURNS text LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $f$ SELECT upper(encode(convert_to(s, 'UTF8'), 'hex')) $f$;

CREATE OR REPLACE FUNCTION amount_sum_step(state text, v text) RETURNS text LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $f$
  SELECT CASE
    WHEN state LIKE 'amount_sum refused%' OR v IS NULL THEN state
    WHEN v ~ '^(0|-?[1-9][0-9]*)$' THEN (state::numeric + v::numeric)::text
    ELSE 'amount_sum refused text that is not canonical (' || to_json(CASE WHEN length(v) > 60 THEN left(v, 60) || '…' ELSE v END)::text || ')'
  END $f$;
CREATE OR REPLACE FUNCTION amount_sum_step(state text, v bigint) RETURNS text LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $f$
  SELECT CASE WHEN state LIKE 'amount_sum refused%' OR v IS NULL THEN state ELSE (state::numeric + v)::text END $f$;
CREATE OR REPLACE FUNCTION amount_sum_step(state text, v double precision) RETURNS text LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $f$
  SELECT CASE WHEN state LIKE 'amount_sum refused%' OR v IS NULL THEN state ELSE 'amount_sum refused a REAL value (' || v::text || ')' END $f$;
DROP AGGREGATE IF EXISTS amount_sum(text);
DROP AGGREGATE IF EXISTS amount_sum(bigint);
DROP AGGREGATE IF EXISTS amount_sum(double precision);
CREATE AGGREGATE amount_sum(text) (SFUNC = amount_sum_step, STYPE = text, INITCOND = '0', PARALLEL = SAFE);
CREATE AGGREGATE amount_sum(bigint) (SFUNC = amount_sum_step, STYPE = text, INITCOND = '0', PARALLEL = SAFE);
CREATE AGGREGATE amount_sum(double precision) (SFUNC = amount_sum_step, STYPE = text, INITCOND = '0', PARALLEL = SAFE);
`
