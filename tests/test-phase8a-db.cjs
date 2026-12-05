/**
 * Stage 8A PostgreSQL integration tests for the directory report RPC.
 *
 * These tests run the real migration against real PostgreSQL (PGlite, the
 * Postgres WASM build) and exercise the same `select public.submit_directory_report($1::jsonb)`
 * call that PostgREST makes for:
 *
 *   POST /rest/v1/rpc/submit_directory_report
 *   {"report": {...}}
 *
 * Run with:
 *   NODE_PATH=/root/.hermes/cache/scratch/phase8a-pglite/node_modules \
 *     node --test tests/test-phase8a-db.cjs
 *
 * Or simply: tests/phase8a-db-run.sh
 *
 * The test DB is in-memory and disposable. It never touches a production
 * Supabase project and never uses service_role.
 */

"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { test, describe, it, before, after, beforeEach } = require("node:test");

let PGlite;
try {
  ({ PGlite } = require("@electric-sql/pglite"));
} catch (error) {
  console.error(
    "PGlite is not resolvable. Install it in an isolated scratch directory and set NODE_PATH:\n" +
      "  npm install --prefix /root/.hermes/cache/scratch/phase8a-pglite @electric-sql/pglite@0.6.1\n" +
      "  NODE_PATH=/root/.hermes/cache/scratch/phase8a-pglite/node_modules node --test tests/test-phase8a-db.cjs\n"
  );
  throw error;
}

const ROOT = path.resolve(__dirname, "..");
const MIGRATION_PATH = path.join(
  ROOT,
  "supabase",
  "migrations",
  "20261205000000_phase8a_directory_reports.sql"
);
const MIGRATION_SQL = fs.readFileSync(MIGRATION_PATH, "utf8");

const RPC_SQL =
  "select public.submit_directory_report($1::jsonb) as result";

let db;
let adminRows;

function reportPayload(overrides = {}) {
  return {
    report: {
      property_id: "test-casino",
      property_name: "Test Casino",
      field: "minimum_bet",
      observed: "The $10 craps table now has a $15 minimum.",
      evidence_url: "https://example.com/conditions",
      notes: "Seen near the north pit around 14:00.",
      ...overrides,
    },
  };
}

function withoutKeys(report, keys) {
  const copy = { ...report };
  for (const key of keys) delete copy[key];
  return copy;
}

async function resetData() {
  await db.exec("reset role");
  await db.exec("truncate public.directory_reports restart identity");
}

async function asRole(role, fn) {
  await db.exec(`set role ${role}`);
  try {
    return await fn();
  } finally {
    await db.exec("reset role");
  }
}

async function rpc(payload) {
  assert.deepEqual(
    Object.keys(payload),
    ["report"],
    "the HTTP body shape is exactly {report: {...}}"
  );
  return asRole("anon", async () => {
    const result = await db.query(RPC_SQL, [JSON.stringify(payload.report)]);
    return result.rows[0].result;
  });
}

async function rawRpc(value) {
  return asRole("anon", async () => {
    const result = await db.query(RPC_SQL, [JSON.stringify(value)]);
    return result.rows[0].result;
  });
}

async function expectSqlState(fn, expectedCode) {
  try {
    await fn();
  } catch (error) {
    assert.equal(
      error.code,
      expectedCode,
      `expected SQLSTATE ${expectedCode}, got ${error.code}: ${error.message}`
    );
    return error;
  }
  assert.fail(`expected SQLSTATE ${expectedCode}, but the call succeeded`);
}

async function count() {
  const result = await db.query(
    "select pg_catalog.count(*)::int as n from public.directory_reports"
  );
  return result.rows[0].n;
}

async function seedRows(total, { day = "today", prefix = "seed" } = {}) {
  await db.query(
    `insert into public.directory_reports
       (property_id, property_name, field, observed, dedupe_hash, dedupe_day)
     select $1::text || i::text,
            $1::text || ' property ' || i::text,
            'other',
            'Seed observation ' || i::text,
            pg_catalog.md5($1::text || ':' || $2::text || ':' || i::text),
            case when $2::text = 'today'
                 then (pg_catalog.now() at time zone 'utc')::date
                 else (pg_catalog.now() at time zone 'utc')::date - 1
            end
       from pg_catalog.generate_series(1, $3::int) as i`,
    [prefix, day, total]
  );
}

before(async () => {
  db = new PGlite();
  // Supabase always supplies these roles. The migration intentionally does not
  // create or alter them.
  await db.exec(`
    create role anon nologin;
    create role authenticated nologin;
    create role service_role nologin bypassrls;
    grant usage on schema public to anon, authenticated, service_role;
  `);
  // Emulate hosted Supabase default privileges, which grant ALL on new public
  // objects to these API roles. The migration must strip every one of them.
  await db.exec(`
    alter default privileges in schema public
      grant all on tables to anon, authenticated, service_role;
    alter default privileges in schema public
      grant all on sequences to anon, authenticated, service_role;
    alter default privileges in schema public
      grant all on functions to anon, authenticated, service_role;
  `);
  // Prove the fixture really reproduced hosted defaults before the migration
  // strips them; otherwise the revoke assertions would be vacuous.
  await db.exec(`
    create table public.__grant_probe (id int);
    create function public.__grant_probe_fn() returns int
      language sql as 'select 1';
  `);
  const probe = await db.query(
    `select
       pg_catalog.has_table_privilege('anon', 'public.__grant_probe', 'SELECT') as anon_table,
       pg_catalog.has_table_privilege('service_role', 'public.__grant_probe', 'INSERT') as service_table,
       pg_catalog.has_function_privilege('anon', 'public.__grant_probe_fn()', 'EXECUTE') as anon_fn,
       pg_catalog.has_function_privilege('service_role', 'public.__grant_probe_fn()', 'EXECUTE') as service_fn`
  );
  for (const value of Object.values(probe.rows[0])) {
    assert.equal(value, true, "default-privilege fixture did not apply");
  }
  await db.exec(`
    drop function public.__grant_probe_fn();
    drop table public.__grant_probe;
  `);
  await db.exec(MIGRATION_SQL);
  adminRows = async () =>
    asRole("directory_admin", async () => {
      const result = await db.query(
        `select id, property_id, property_name, field, observed,
                evidence_url, notes, created_at, dedupe_day, dedupe_hash
           from public.directory_reports
          order by id`
      );
      return result.rows;
    });
});

after(async () => {
  await db.close();
});

beforeEach(resetData);

describe("migration shape, roles, and grants", () => {
  it("is a plain migration with no IP or header plumbing", () => {
    const code = MIGRATION_SQL.split("\n")
      .filter((line) => !line.trim().startsWith("--"))
      .join("\n")
      .toLowerCase();
    assert.match(
      code,
      /revoke all on table public\.directory_reports from service_role;/
    );
    assert.match(
      code,
      /revoke all on function public\.submit_directory_report\(jsonb\) from service_role;/
    );
    assert.equal(/grant[^;]*\bservice_role\b/.test(code), false);
    assert.equal(/\b(inet_client_addr|inet_server_addr|remote_addr)\b/.test(code), false);
    assert.equal(/\b(x-forwarded-for|user-agent|request\.headers)\b/.test(code), false);
    assert.equal(/\bip_address\b/.test(code), false);
  });

  it("creates the NOLOGIN admin role without extra attributes", async () => {
    const result = await db.query(
      `select rolname, rolcanlogin, rolsuper, rolcreatedb, rolcreaterole
         from pg_catalog.pg_roles
        where rolname = 'directory_admin'`
    );
    assert.equal(result.rows.length, 1);
    const role = result.rows[0];
    assert.equal(role.rolcanlogin, false);
    assert.equal(role.rolsuper, false);
    assert.equal(role.rolcreatedb, false);
    assert.equal(role.rolcreaterole, false);
  });

  it("defines a SECURITY DEFINER function with a pinned empty search_path", async () => {
    const result = await db.query(
      `select p.prosecdef,
              p.proconfig,
              pg_catalog.pg_get_userbyid(p.proowner) as owner,
              current_user as migration_role,
              p.provolatile
         from pg_catalog.pg_proc p
         join pg_catalog.pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'public'
          and p.proname = 'submit_directory_report'
          and pg_catalog.pg_get_function_identity_arguments(p.oid) = 'report jsonb'`
    );
    assert.equal(result.rows.length, 1);
    const fn = result.rows[0];
    assert.equal(fn.prosecdef, true);
    assert.equal(fn.owner, fn.migration_role);
    assert.ok(Array.isArray(fn.proconfig));
    assert.ok(
      fn.proconfig.some((setting) => setting === 'search_path=""'),
      `expected search_path="" pin, got ${JSON.stringify(fn.proconfig)}`
    );
  });

  it("grants EXECUTE to anon only, never PUBLIC or other API roles", async () => {
    const acl = await db.query(
      `select
         pg_catalog.has_function_privilege(
           'anon', 'public.submit_directory_report(jsonb)', 'EXECUTE'
         ) as anon_exec,
         pg_catalog.has_function_privilege(
           'authenticated', 'public.submit_directory_report(jsonb)', 'EXECUTE'
         ) as authenticated_exec,
         pg_catalog.has_function_privilege(
           'service_role', 'public.submit_directory_report(jsonb)', 'EXECUTE'
         ) as service_exec,
         (select pg_catalog.count(*)::int
            from pg_catalog.pg_proc p,
                 pg_catalog.aclexplode(p.proacl) a
           where p.oid = 'public.submit_directory_report(jsonb)'::pg_catalog.regprocedure
             and a.grantee = 0) as public_grants`
    );
    assert.equal(acl.rows[0].anon_exec, true);
    assert.equal(acl.rows[0].authenticated_exec, false);
    assert.equal(acl.rows[0].service_exec, false);
    assert.equal(acl.rows[0].public_grants, 0);
  });

  it("denies every direct table privilege to API roles", async () => {
    const result = await db.query(
      `select
         pg_catalog.has_table_privilege('anon', 'public.directory_reports', 'SELECT') as anon_select,
         pg_catalog.has_table_privilege('anon', 'public.directory_reports', 'INSERT') as anon_insert,
         pg_catalog.has_table_privilege('anon', 'public.directory_reports', 'UPDATE') as anon_update,
         pg_catalog.has_table_privilege('anon', 'public.directory_reports', 'DELETE') as anon_delete,
         pg_catalog.has_table_privilege('authenticated', 'public.directory_reports', 'SELECT') as auth_select,
         pg_catalog.has_table_privilege('authenticated', 'public.directory_reports', 'INSERT') as auth_insert,
         pg_catalog.has_table_privilege('authenticated', 'public.directory_reports', 'UPDATE') as auth_update,
         pg_catalog.has_table_privilege('authenticated', 'public.directory_reports', 'DELETE') as auth_delete,
         pg_catalog.has_table_privilege('service_role', 'public.directory_reports', 'SELECT') as service_select,
         pg_catalog.has_table_privilege('service_role', 'public.directory_reports', 'INSERT') as service_insert,
         pg_catalog.has_table_privilege('service_role', 'public.directory_reports', 'UPDATE') as service_update,
         pg_catalog.has_table_privilege('service_role', 'public.directory_reports', 'DELETE') as service_delete`
    );
    for (const value of Object.values(result.rows[0])) assert.equal(value, false);

    const sequence = await db.query(
      `select
         pg_catalog.has_sequence_privilege('anon', 'public.directory_reports_id_seq', 'USAGE') as anon_usage,
         pg_catalog.has_sequence_privilege('authenticated', 'public.directory_reports_id_seq', 'USAGE') as auth_usage,
         pg_catalog.has_sequence_privilege('service_role', 'public.directory_reports_id_seq', 'USAGE') as service_usage`
    );
    for (const value of Object.values(sequence.rows[0])) assert.equal(value, false);
  });

  it("revokes hosted default grants from service_role despite BYPASSRLS", async () => {
    const role = await db.query(
      `select rolcanlogin, rolbypassrls
         from pg_catalog.pg_roles
        where rolname = 'service_role'`
    );
    // BYPASSRLS is a row-visibility attribute; it does not replace GRANT.
    assert.equal(role.rows[0].rolcanlogin, false);
    assert.equal(role.rows[0].rolbypassrls, true);

    await expectSqlState(
      () => asRole("service_role", () => db.query("select * from public.directory_reports")),
      "42501"
    );
    await expectSqlState(
      () =>
        asRole("service_role", () =>
          db.query(
            `insert into public.directory_reports
               (property_name, field, observed, dedupe_hash)
             values ('X', 'other', 'service write', 'x')`
          )
        ),
      "42501"
    );
    await expectSqlState(
      () =>
        asRole("service_role", () =>
          db.query(RPC_SQL, [JSON.stringify(reportPayload().report)])
        ),
      "42501"
    );
    assert.equal(await count(), 0);
  });

  it("rejects direct anon SELECT and INSERT with insufficient_privilege", async () => {
    await expectSqlState(
      () => asRole("anon", () => db.query("select * from public.directory_reports")),
      "42501"
    );
    await expectSqlState(
      () =>
        asRole("anon", () =>
          db.query(
            `insert into public.directory_reports
               (property_name, field, observed, dedupe_hash)
             values ('X', 'other', 'direct write', 'x')`
          )
        ),
      "42501"
    );
  });

  it("enables owner-exempt RLS with only the admin read policy", async () => {
    const table = await db.query(
      `select relrowsecurity, relforcerowsecurity,
              pg_catalog.pg_get_userbyid(relowner) as owner,
              current_user as migration_role
         from pg_catalog.pg_class
        where oid = 'public.directory_reports'::pg_catalog.regclass`
    );
    assert.equal(table.rows[0].relrowsecurity, true);
    assert.equal(table.rows[0].relforcerowsecurity, false);
    assert.equal(table.rows[0].owner, table.rows[0].migration_role);

    const policies = await db.query(
      `select polname, polcmd, pg_catalog.pg_get_userbyid(polroles[1]) as role_name
         from pg_catalog.pg_policy
        where polrelid = 'public.directory_reports'::pg_catalog.regclass
        order by polname`
    );
    assert.equal(policies.rows.length, 1);
    assert.equal(policies.rows[0].polname, "directory_reports_admin_select");
    assert.equal(policies.rows[0].polcmd, "r");
    assert.equal(policies.rows[0].role_name, "directory_admin");
  });

  it("lets the dashboard admin role read but not write", async () => {
    assert.equal(await rpc(reportPayload()), true);
    const rows = await adminRows();
    assert.equal(rows.length, 1);
    assert.equal(rows[0].property_id, "test-casino");

    await expectSqlState(
      () =>
        asRole("directory_admin", () =>
          db.query(
            `insert into public.directory_reports
               (property_name, field, observed, dedupe_hash)
             values ('X', 'other', 'admin write', 'x')`
          )
        ),
      "42501"
    );
  });
});

describe("input validation", () => {
  it("inserts a valid full report and returns JSON true", async () => {
    const result = await rpc(reportPayload());
    assert.equal(result, true);

    const rows = await adminRows();
    assert.equal(rows.length, 1);
    assert.equal(rows[0].property_id, "test-casino");
    assert.equal(rows[0].property_name, "Test Casino");
    assert.equal(rows[0].field, "minimum_bet");
    assert.equal(rows[0].observed, "The $10 craps table now has a $15 minimum.");
    assert.equal(rows[0].evidence_url, "https://example.com/conditions");
    assert.equal(rows[0].notes, "Seen near the north pit around 14:00.");
    assert.ok(rows[0].created_at);
    assert.ok(rows[0].dedupe_day);
    assert.match(rows[0].dedupe_hash, /^[0-9a-f]{64}$/);
  });

  it("accepts a report with no optional keys at all", async () => {
    const base = reportPayload().report;
    assert.equal(
      await rpc({
        report: withoutKeys(base, ["property_id", "evidence_url", "notes"]),
      }),
      true
    );
  });

  it("accepts omitted optional keys and stores NULL", async () => {
    const base = reportPayload().report;
    const payload = {
      report: withoutKeys(base, ["property_id", "evidence_url", "notes"]),
    };
    assert.equal(await rpc(payload), true);
    const rows = await adminRows();
    assert.equal(rows.length, 1);
    assert.equal(rows[0].property_id, null);
    assert.equal(rows[0].evidence_url, null);
    assert.equal(rows[0].notes, null);
  });

  it("accepts explicit null optional values", async () => {
    assert.equal(
      await rpc(
        reportPayload({ property_id: null, evidence_url: null, notes: null })
      ),
      true
    );
  });

  it("trims outer whitespace before storing", async () => {
    assert.equal(
      await rpc(
        reportPayload({
          property_id: "  test-casino  ",
          property_name: "  Test Casino  ",
          observed: "  Table minimum moved to $15.  ",
          notes: "  note  ",
        })
      ),
      true
    );
    const rows = await adminRows();
    assert.equal(rows[0].property_id, "test-casino");
    assert.equal(rows[0].property_name, "Test Casino");
    assert.equal(rows[0].observed, "Table minimum moved to $15.");
    assert.equal(rows[0].notes, "note");
  });

  it("accepts every allowed field value", async () => {
    const fields = [
      "minimum_bet",
      "game_availability",
      "table_rules",
      "last_verified",
      "other",
    ];
    for (const [index, field] of fields.entries()) {
      assert.equal(
        await rpc(
          reportPayload({
            property_id: `field-${index}`,
            property_name: `Field ${index}`,
            field,
            observed: `Observation for ${field}.`,
            evidence_url: null,
            notes: null,
          })
        ),
        true,
        field
      );
    }
    assert.equal(await count(), fields.length);
  });

  it("accepts exact length boundaries", async () => {
    const cases = [
      {
        property_id: "p".repeat(100),
        property_name: "N".repeat(120),
        observed: "abc",
        evidence_url: `https://e.co/${"a".repeat(487)}`,
        notes: "n".repeat(500),
      },
      {
        property_id: "boundary-two",
        property_name: "Boundary Two",
        observed: "o".repeat(1000),
        evidence_url: `https://e.co/${"b".repeat(487)}`,
        notes: null,
      },
    ];
    for (const [index, values] of cases.entries()) {
      const payload = reportPayload({
        ...values,
        property_id: index === 0 ? values.property_id : values.property_id,
      });
      assert.equal(await rpc(payload), true, `boundary case ${index}`);
    }
    const rows = await adminRows();
    assert.equal(rows[0].evidence_url.length, 500);
    assert.equal(rows[0].notes.length, 500);
    assert.equal(rows[1].observed.length, 1000);
  });

  it("accepts uppercase HTTP schemes and URLs without a path", async () => {
    assert.equal(
      await rpc(reportPayload({ evidence_url: "HTTP://EXAMPLE.COM" })),
      true
    );
  });

  it("trims tab and newline padding from required values", async () => {
    assert.equal(
      await rpc(
        reportPayload({
          property_id: "\t test-casino \n",
          property_name: "\tTest Casino\n",
          observed: "\nTable minimum moved to $15.\t",
          notes: "\t note \n",
        })
      ),
      true
    );
    const rows = await adminRows();
    assert.equal(rows[0].property_id, "test-casino");
    assert.equal(rows[0].property_name, "Test Casino");
    assert.equal(rows[0].observed, "Table minimum moved to $15.");
    assert.equal(rows[0].notes, "note");
  });

  const invalidCases = [
    ["null report", null],
    ["array report", []],
    ["string report", "not an object"],
    ["number report", 42],
    ["empty object", {}],
    [
      "missing property_name",
      withoutKeys(reportPayload().report, ["property_name"]),
    ],
    ["missing field", withoutKeys(reportPayload().report, ["field"])],
    ["missing observed", withoutKeys(reportPayload().report, ["observed"])],
    ["unknown key", { ...reportPayload().report, contract: "extra" }],
    ["empty property_name", reportPayload({ property_name: "" }).report],
    [
      "whitespace property_name",
      reportPayload({ property_name: "   " }).report,
    ],
    [
      "property_name too long",
      reportPayload({ property_name: "n".repeat(121) }).report,
    ],
    [
      "property_id too long",
      reportPayload({ property_id: "p".repeat(101) }).report,
    ],
    [
      "property_name tabs only",
      reportPayload({ property_name: "\t\t" }).report,
    ],
    [
      "property_name newline only",
      reportPayload({ property_name: "\n" }).report,
    ],
    ["property_name wrong type", reportPayload({ property_name: 7 }).report],
    ["property_name null", reportPayload({ property_name: null }).report],
    ["field tabs only", reportPayload({ field: "\t" }).report],
    ["field wrong type", reportPayload({ field: true }).report],
    ["field null", reportPayload({ field: null }).report],
    ["unknown field", reportPayload({ field: "payouts" }).report],
    ["observed wrong type", reportPayload({ observed: ["x"] }).report],
    ["observed null", reportPayload({ observed: null }).report],
    ["observed too short", reportPayload({ observed: "ab" }).report],
    [
      "observed too long",
      reportPayload({ observed: "o".repeat(1001) }).report,
    ],
    [
      "observed only spaces",
      reportPayload({ observed: "   " }).report,
    ],
    [
      "observed only tabs",
      reportPayload({ observed: "\t\t\t" }).report,
    ],
    [
      "observed only newlines",
      reportPayload({ observed: "\n\n\n" }).report,
    ],
    ["property_id wrong type", reportPayload({ property_id: 12 }).report],
    [
      "evidence_url wrong type",
      reportPayload({ evidence_url: false }).report,
    ],
    [
      "evidence_url not http",
      reportPayload({ evidence_url: "ftp://example.com/file" }).report,
    ],
    [
      "evidence_url without host",
      reportPayload({ evidence_url: "https://" }).report,
    ],
    [
      "evidence_url with space",
      reportPayload({ evidence_url: "https://example.com/a b" }).report,
    ],
    [
      "evidence_url too long",
      reportPayload({ evidence_url: `https://e.co/${"a".repeat(489)}` }).report,
    ],
    ["notes wrong type", reportPayload({ notes: [] }).report],
    ["notes too long", reportPayload({ notes: "n".repeat(501) }).report],
  ];

  for (const [name, report] of invalidCases) {
    it(`rejects ${name} with PT400 and inserts nothing`, async () => {
      await expectSqlState(() => rawRpc(report), "PT400");
      assert.equal(await count(), 0);
    });
  }

  it("rejects a non-string property_id in an otherwise valid payload", async () => {
    await expectSqlState(() => rpc(reportPayload({ property_id: 0 })), "PT400");
    assert.equal(await count(), 0);
  });

  it("does not echo an attacker-controlled unknown key in the error", async () => {
    const hostileKey = "z".repeat(300);
    const report = { ...reportPayload().report, [hostileKey]: "ignored" };
    try {
      await rawRpc(report);
      assert.fail("expected unknown key rejection");
    } catch (error) {
      assert.equal(error.code, "PT400");
      assert.equal(error.message.includes(hostileKey.slice(0, 20)), false);
      assert.ok(error.message.length < 120, error.message);
    }
    assert.equal(await count(), 0);
  });
});

describe("duplicate suppression", () => {
  it("rejects the same report twice on the same UTC day with PT429", async () => {
    assert.equal(await rpc(reportPayload()), true);
    await expectSqlState(() => rpc(reportPayload()), "PT429");
    assert.equal(await count(), 1);
  });

  it("normalises case and whitespace when detecting duplicates", async () => {
    assert.equal(await rpc(reportPayload()), true);
    await expectSqlState(
      () =>
        rpc(
          reportPayload({
            observed: "  the   $10 CRAPS table now has a $15 minimum.  ",
          })
        ),
      "PT429"
    );
    assert.equal(await count(), 1);
  });

  it("does not let different notes bypass duplicate suppression", async () => {
    assert.equal(await rpc(reportPayload()), true);
    await expectSqlState(
      () => rpc(reportPayload({ notes: "A completely different note." })),
      "PT429"
    );
    assert.equal(await count(), 1);
  });

  it("accepts a different observation for the same property", async () => {
    assert.equal(await rpc(reportPayload()), true);
    assert.equal(
      await rpc(reportPayload({ observed: "A second, genuinely different change." })),
      true
    );
    assert.equal(await count(), 2);
  });
});

describe("hard quotas and spam control", () => {
  it("stops at five reports per property per UTC day", async () => {
    // Seed four reports for one property directly as the DB admin. This
    // bypasses the RPC only to set up the boundary cheaply.
    await db.query(
      `insert into public.directory_reports
         (property_id, property_name, field, observed, dedupe_hash, dedupe_day)
       select 'capped-casino', 'Capped Casino', 'other',
              'Seed ' || i::text,
              pg_catalog.md5('capped:' || i::text),
              (pg_catalog.now() at time zone 'utc')::date
         from pg_catalog.generate_series(1, 4) as i`
    );
    assert.equal(
      await rpc(
        reportPayload({
          property_id: "capped-casino",
          property_name: "Capped Casino",
          observed: "The fifth distinct observation is allowed.",
          evidence_url: null,
          notes: null,
        })
      ),
      true
    );
    await expectSqlState(
      () =>
        rpc(
          reportPayload({
            property_id: "capped-casino",
            property_name: "Capped Casino",
            observed: "The sixth distinct observation is rejected.",
            evidence_url: null,
            notes: null,
          })
        ),
      "PT429"
    );
    assert.equal(await count(), 5);
  });

  it("enforces the 200/day global cap without inserting the extra row", async () => {
    await seedRows(199, { prefix: "daily" });
    assert.equal(
      await rpc(
        reportPayload({
          property_id: "daily-fresh",
          property_name: "Daily Fresh",
          observed: "One report fits under the daily cap.",
        })
      ),
      true
    );
    await expectSqlState(
      () =>
        rpc(
          reportPayload({
            property_id: "daily-over",
            property_name: "Daily Over",
            observed: "This one exceeds the daily cap.",
          })
        ),
      "PT429"
    );
    assert.equal(await count(), 200);
  });

  it("enforces the 5,000-row total cap without inserting the extra row", async () => {
    await seedRows(4999, { day: "yesterday", prefix: "total" });
    assert.equal(
      await rpc(
        reportPayload({
          property_id: "total-fresh",
          property_name: "Total Fresh",
          observed: "The five-thousandth report is accepted.",
        })
      ),
      true
    );
    await expectSqlState(
      () =>
        rpc(
          reportPayload({
            property_id: "total-over",
            property_name: "Total Over",
            observed: "This report exceeds the total cap.",
          })
        ),
      "PT429"
    );
    assert.equal(await count(), 5000);
  });
});

describe("stored-data privacy", () => {
  it("has no IP, user-agent, or reporter-contact columns", async () => {
    const result = await db.query(
      `select column_name
         from information_schema.columns
        where table_schema = 'public'
          and table_name = 'directory_reports'`
    );
    const names = result.rows.map((row) => row.column_name);
    for (const forbidden of [
      "ip",
      "ip_address",
      "remote_addr",
      "user_agent",
      "headers",
      "reporter_contact",
    ]) {
      assert.equal(names.includes(forbidden), false, forbidden);
    }
    assert.deepEqual(
      names.sort(),
      [
        "created_at",
        "dedupe_day",
        "dedupe_hash",
        "evidence_url",
        "field",
        "id",
        "notes",
        "observed",
        "property_id",
        "property_name",
      ].sort()
    );
  });
});
