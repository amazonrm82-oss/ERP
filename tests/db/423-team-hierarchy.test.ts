import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addMember, asAdmin, asUser, closePool, count, createOrg, createUser, pgError, TEST_DB_URL } from "./helpers";

afterAll(async () => {
  await closePool();
});

type U = { id: string };

// PRM-05: a team's parent team. Trigger teams_parent_tree (no cycle, at most 5 levels, every writer);
// the access rules already follow the chain (app.manages_team), so a manager of a parent team reads the
// records of every team below it.
describe("team hierarchy (PRM-05)", () => {
  let owner: U, admin: U, manager: U, member: U, other: U;
  let org: string, otherOrg: string;

  const newTeam = (userId: string, name: string, parent: string | null = null, orgId?: string) =>
    asUser(userId, async (q) =>
      (await q<{ id: string }>("insert into public.teams (organization_id, name, parent_team_id) values ($1, $2, $3) returning id", [orgId ?? org, name, parent])).rows[0].id,
    );
  const setParent = (userId: string, id: string, parent: string | null) =>
    asUser(userId, async (q) => (await q("update public.teams set parent_team_id = $2 where id = $1", [id, parent])).rowCount);
  const parentOf = (id: string) =>
    asAdmin(async (q) => (await q<{ p: string | null }>("select parent_team_id as p from public.teams where id = $1", [id])).rows[0].p);
  // a chain of n teams, each under the previous one; returns them top first
  const chain = async (n: number, label: string) => {
    const ids: string[] = [];
    for (let i = 0; i < n; i++) {
      ids.push(await newTeam(owner.id, `${label} ${i + 1}`, ids[i - 1] ?? null));
    }
    return ids;
  };

  beforeAll(async () => {
    owner = await createUser("teamtree-owner");
    org = await createOrg(owner.id);
    admin = await addMember(org, owner.id, "admin", "teamtree-admin");
    manager = await addMember(org, owner.id, "manager", "teamtree-manager");
    member = await addMember(org, owner.id, "member", "teamtree-member");
    other = await createUser("teamtree-other");
    otherOrg = await createOrg(other.id);
  });

  it("an admin sets and clears a parent team; members see the link", async () => {
    const parent = await newTeam(admin.id, "אזור צפון");
    const child = await newTeam(admin.id, "חיפה", parent);
    const second = await newTeam(admin.id, "עכו");
    expect(await setParent(admin.id, second, parent)).toBe(1);
    expect(await parentOf(second)).toBe(parent);
    expect(
      await asUser(member.id, (q) => count(q, "select 1 from public.teams where organization_id = $1 and parent_team_id = $2", [org, parent])),
    ).toBe(2);
    expect(await setParent(admin.id, child, null)).toBe(1);
    expect(await parentOf(child)).toBeNull();
  });

  it("a manager or member cannot change a parent team (RLS: no row changes)", async () => {
    const parent = await newTeam(owner.id, "אב לחברים");
    const child = await newTeam(owner.id, "בן לחברים");
    expect(await setParent(manager.id, child, parent)).toBe(0);
    expect(await setParent(member.id, child, parent)).toBe(0);
    expect(await parentOf(child)).toBeNull();
  });

  it("a team cannot be its own parent", async () => {
    const id = await newTeam(owner.id, "עצמי");
    const e = await pgError(setParent(owner.id, id, id));
    expect(e.code).toBe("23514");
  });

  it("a team cannot sit under one of its own sub-teams", async () => {
    const [a, b, c] = await chain(3, "מעגל");
    const direct = await pgError(setParent(owner.id, a, b));
    expect(direct.code).toBe("P0001");
    expect(direct.hint).toBe("team:parent_cycle");
    const deep = await pgError(setParent(owner.id, a, c));
    expect(deep.hint).toBe("team:parent_cycle");
    expect(await parentOf(a)).toBeNull();
  });

  it("server writers are checked for cycles too", async () => {
    const [a, b] = await chain(2, "שרת");
    const e = await pgError(asAdmin((q) => q("update public.teams set parent_team_id = $2 where id = $1", [a, b])));
    expect(e.hint).toBe("team:parent_cycle");
  });

  it("the tree may have 5 levels, not 6", async () => {
    const ids = await chain(5, "עומק");
    expect(await parentOf(ids[4])).toBe(ids[3]);
    const e = await pgError(newTeam(owner.id, "עומק 6", ids[4]));
    expect(e.code).toBe("P0001");
    expect(e.hint).toBe("team:parent_depth");
  });

  it("moving a subtree counts the levels below the moved team", async () => {
    const top = await chain(3, "עליון");
    const sub = await chain(3, "תת");
    // 3 above + 3 levels of the moved subtree = 6
    const e = await pgError(setParent(owner.id, sub[0], top[2]));
    expect(e.hint).toBe("team:parent_depth");
    // 2 + 3 = 5 is fine
    expect(await setParent(owner.id, sub[0], top[1])).toBe(1);
    expect(await parentOf(sub[0])).toBe(top[1]);
  });

  it("deleting a parent team leaves its sub-teams at the top", async () => {
    const [a, b] = await chain(2, "מחיקה");
    await asUser(owner.id, (q) => q("delete from public.teams where id = $1", [a]));
    expect(await parentOf(b)).toBeNull();
  });

  it("a parent of another organization is refused by the foreign key", async () => {
    const foreign = await newTeam(other.id, "זר", null, otherOrg);
    const mine = await newTeam(owner.id, "מקומי");
    const e = await pgError(setParent(owner.id, mine, foreign));
    expect(e.code).toBe("23503");
    expect(await parentOf(mine)).toBeNull();
  });

  // two sessions of the owner, each in its own open transaction
  const session = async (isolation: "read committed" | "repeatable read" | "serializable") => {
    const client = new Client({ connectionString: TEST_DB_URL });
    await client.connect();
    await client.query(`begin isolation level ${isolation}`);
    await client.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ sub: owner.id, role: "authenticated" })]);
    await client.query("set local role authenticated");
    return client;
  };
  const end = async (client: Client) => {
    await client.query("rollback").catch(() => undefined);
    await client.end();
  };

  it("two read-committed writes that would close a cycle together: the second waits and is refused", async () => {
    const x = await newTeam(owner.id, "מרוץ א");
    const y = await newTeam(owner.id, "מרוץ ב");
    const first = await session("read committed");
    const second = await session("read committed");
    try {
      await first.query("update public.teams set parent_team_id = $2 where id = $1", [x, y]);
      // waits for the first one's advisory lock inside the trigger
      const pending = pgError(second.query("update public.teams set parent_team_id = $2 where id = $1", [y, x]));
      await new Promise((resolve) => setTimeout(resolve, 300));
      await first.query("commit");
      const e = await pending;
      expect(e.code).toBe("P0001");
      expect(e.hint).toBe("team:parent_cycle");
    } finally {
      await end(first);
      await end(second);
    }
    expect(await parentOf(x)).toBe(y);
    expect(await parentOf(y)).toBeNull();
  });

  for (const isolation of ["repeatable read", "serializable"] as const) {
    it(`under ${isolation} a write on an older snapshot cannot close a cycle (40001)`, async () => {
      const x = await newTeam(owner.id, `ישן א ${isolation}`);
      const y = await newTeam(owner.id, `ישן ב ${isolation}`);
      const late = await session(isolation);
      try {
        // the snapshot is taken here, before the other write commits
        await late.query("select count(*) from public.teams");
        expect(await setParent(owner.id, x, y)).toBe(1);
        const e = await pgError(late.query("update public.teams set parent_team_id = $2 where id = $1", [y, x]));
        expect(e.code).toBe("40001");
      } finally {
        await end(late);
      }
      expect(await parentOf(x)).toBe(y);
      expect(await parentOf(y)).toBeNull();
    });
  }

  it("on old data a long loop is called a cycle, not a depth problem", async () => {
    // seven teams in a loop, written as server data with triggers set aside (as before the guard)
    const ids = await asAdmin(async (q) => {
      await q("set local session_replication_role = replica");
      const made: string[] = [];
      for (let i = 0; i < 7; i++) {
        made.push((await q<{ id: string }>("insert into public.teams (organization_id, name) values ($1, $2) returning id", [org, `לולאה ${i}`])).rows[0].id);
      }
      for (let i = 0; i < 7; i++) {
        await q("update public.teams set parent_team_id = $2 where id = $1", [made[i], made[(i + 1) % 7]]);
      }
      return made;
    });
    const loose = await newTeam(owner.id, "מחוץ ללולאה");
    const e = await pgError(setParent(owner.id, loose, ids[0]));
    expect(e.hint).toBe("team:parent_cycle");
    await asAdmin((q) => q("update public.teams set parent_team_id = null where id = any($1)", [ids]));
  });

  it("a manager of a parent team reads the records of every team below it", async () => {
    const [top, middle, bottom] = await chain(3, "קריאה");
    await asAdmin((q) =>
      q("insert into public.team_members (organization_id, team_id, user_id, is_manager) values ($1, $2, $3, true)", [org, top, manager.id]),
    );
    await asAdmin((q) =>
      q("insert into public.team_members (organization_id, team_id, user_id) values ($1, $2, $3)", [org, bottom, member.id]),
    );
    await asUser(owner.id, (q) => q("update public.organizations set record_visibility = 'team' where id = $1", [org]));
    try {
      const companyId = await asUser(member.id, async (q) =>
        (await q<{ id: string }>("insert into public.companies (organization_id, name, team_id) values ($1, 'של הצוות התחתון', $2) returning id", [org, bottom])).rows[0].id,
      );
      expect(await asUser(manager.id, (q) => count(q, "select 1 from public.companies where id = $1", [companyId]))).toBe(1);
      // cut the chain: the manager no longer reaches the bottom team
      expect(await setParent(owner.id, middle, null)).toBe(1);
      expect(await asUser(manager.id, (q) => count(q, "select 1 from public.companies where id = $1", [companyId]))).toBe(0);
    } finally {
      await asUser(owner.id, (q) => q("update public.organizations set record_visibility = 'org' where id = $1", [org]));
    }
  });
});
