import assert from "node:assert/strict";
import { test } from "node:test";
import type { Address, PublicClient } from "viem";
import { deploymentFacts, problemsIn, type DeploymentFacts, type TokenFacts } from "../modules/deployment/check.ts";

const token: TokenFacts = {
  faucetHandsOutAnother: false,
  faucetCanCreate: true,
  ownerCanCreate: false,
  ownerCanAllowOthers: false,
  poolReserve: 100n,
  poolBalance: 100n,
  ownerBalance: 1n,
};
const good: DeploymentFacts = { paused: false, base: token, quote: token };

const [POOL, FAUCET, OWNER, BASE, QUOTE] = ["0x01", "0x02", "0x03", "0x04", "0x05"] as unknown as Address[];

/** A chain on which these role holders exist, answering only what a contract would. */
function chainWith(roles: Array<[Address, "mint" | "admin", Address]>): Pick<PublicClient, "readContract"> {
  const answer = async (call: { address: Address; functionName: string; args?: readonly unknown[] }) => {
    const { address, functionName, args = [] } = call;
    if (functionName === "owner") return OWNER;
    if (functionName === "baseToken") return BASE;
    if (functionName === "quoteToken") return QUOTE;
    if (functionName === "paused") return false;
    if (functionName === "MINTER_ROLE") return "mint";
    if (functionName === "DEFAULT_ADMIN_ROLE") return "admin";
    if (functionName === "hasRole") {
      return roles.some(([token, role, holder]) => token === address && role === args[0] && holder === args[1]);
    }
    return 7n;
  };
  return { readContract: answer } as unknown as Pick<PublicClient, "readContract">;
}

test("each fact about roles is asked of the right token and the right account", async () => {
  const faucetMints: Array<[Address, "mint", Address]> = [[BASE!, "mint", FAUCET!], [QUOTE!, "mint", FAUCET!]];
  const facts = (more: Array<[Address, "mint" | "admin", Address]>) =>
    deploymentFacts(chainWith([...faucetMints, ...more]), { chainId: 1, pool: POOL!, faucet: FAUCET!, startBlock: 1 });
  assert.deepEqual(problemsIn(await facts([])), []);
  assert.deepEqual(problemsIn(await facts([[BASE!, "mint", OWNER!]])), ["the owner can still create the base token"]);
  assert.deepEqual(problemsIn(await facts([[QUOTE!, "admin", OWNER!]])), [
    "the owner can still allow others to create the quote token",
  ]);
});

test("a deployment as intended has no problems, even with spare tokens in the pool", () => {
  assert.deepEqual(problemsIn(good), []);
  assert.deepEqual(problemsIn({ ...good, base: { ...token, poolBalance: 101n } }), []);
});

test("each thing that is not as intended is named, for either token", () => {
  assert.deepEqual(problemsIn({ ...good, paused: true }), ["the pool is paused"]);
  const cases: Array<[Partial<TokenFacts>, RegExp]> = [
    [{ faucetHandsOutAnother: true }, /faucet hands out another/],
    [{ faucetCanCreate: false }, /faucet cannot create/],
    [{ ownerCanCreate: true }, /owner can still create/],
    [{ ownerCanAllowOthers: true }, /owner can still allow others/],
    [{ poolReserve: 0n }, /pool holds no/],
    [{ poolBalance: 99n }, /holds less/],
    [{ ownerBalance: 0n }, /to repair the price/],
  ];
  for (const side of ["base", "quote"] as const) {
    for (const [change, expected] of cases) {
      const problems = problemsIn({ ...good, [side]: { ...token, ...change } });
      assert.equal(problems.length, 1, `${side}: ${problems.join()}`);
      assert.match(problems[0]!, expected);
      assert.ok(problems[0]!.includes(`${side} token`), problems[0]);
    }
  }
});
