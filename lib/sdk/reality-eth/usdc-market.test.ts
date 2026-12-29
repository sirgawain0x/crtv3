import { afterEach, describe, expect, it, vi } from "vitest";
import { decodeFunctionData, erc20Abi, zeroHash, type PublicClient } from "viem";
import {
  BASE_USDC,
  buildRealityDappQuestionUrl,
  formatMarketAmount,
  parseUsdc,
  REALITY_ETH,
  REALITY_ETH_KLEROS_USDC_BASE,
  REALITY_USDC,
  USDC_BOND_TIERS,
} from "./market-token";
import { getRealityEthABI, REALITY_ETH_KLEROS_PRECOG_BASE, usdcArbitrator } from "./reality-eth-client";
import { buildClaimWinningsParams, createQuestion, readMarket, submitAnswer } from "./reality-eth-question-wrapper";

const address = "0x1111111111111111111111111111111111111111";
const proxy = "0x2222222222222222222222222222222222222222";
const question = { templateId: 0, questionText: "Event?", arbitrator: proxy, timeout: 600, openingTs: 0, nonce: 1n } as const;
const answer = { questionId: zeroHash, answer: zeroHash, maxPrevious: 500000n, bond: 1000000n };
function setup(credit = 0n, allowance = 0n) {
  const client = { readContract: vi.fn(async ({functionName}) => ({
    balanceOf: credit, allowance, realitio: REALITY_USDC, arbitrator_question_fees: 0n,
  })[functionName]) } as unknown as PublicClient;
  const wallet = {
    account: { address },
    sendUserOperation: vi.fn(async ({uo}) => ({hash: zeroHash})),
    waitForUserOperationTransaction: vi.fn(async () => zeroHash),
  };
  return {client, wallet};
}

afterEach(() => vi.unstubAllEnvs());

describe("Base USDC predictions", () => {
  it("preserves six decimals and rejects silent rounding", () => {
    expect(parseUsdc("1.000001")).toBe(1000001n);
    expect(formatMarketAmount(1000001n, "USDC")).toBe("1.000001");
    expect(formatMarketAmount(10n ** 18n, "ETH")).toBe("1");
    for (const input of ["1.0000001", "-1", "1e6"]) expect(() => parseUsdc(input)).toThrow();
  });

  it("defaults to Kleros Base USDC General Policy proxy when env is unset", () => {
    delete process.env.NEXT_PUBLIC_REALITY_USDC_ARBITRATOR;
    expect(usdcArbitrator()).toBe(REALITY_ETH_KLEROS_USDC_BASE);
  });

  it("blocks old and miswired proxies before signing", async () => {
    const {client, wallet} = setup();
    vi.stubEnv("NEXT_PUBLIC_REALITY_USDC_ARBITRATOR", REALITY_ETH_KLEROS_PRECOG_BASE);
    expect(usdcArbitrator()).toBeNull();
    vi.stubEnv("NEXT_PUBLIC_REALITY_USDC_ARBITRATOR", proxy);
    vi.mocked(client.readContract).mockResolvedValueOnce(REALITY_ETH);
    await expect(createQuestion(client, wallet, question)).rejects.toThrow("does not point");
    expect(wallet.sendUserOperation).not.toHaveBeenCalled();
  });

  it("creates an unfunded question without an approval", async () => {
    vi.stubEnv("NEXT_PUBLIC_REALITY_USDC_ARBITRATOR", proxy);
    const {client, wallet} = setup();
    await createQuestion(client, wallet, question);
    const {uo} = wallet.sendUserOperation.mock.calls[0][0];
    expect(uo).toMatchObject({target: REALITY_USDC, value: 0n});
    expect(decodeFunctionData({abi: getRealityEthABI(), data: uo.data})).toEqual({
      functionName: "askQuestionERC20", args: [0n, "Event?", proxy, 600, 0, 1n, 0n],
    });
  });

  it("uses askQuestionWithMinBondERC20 when a USDC bond tier minimum is set", async () => {
    vi.stubEnv("NEXT_PUBLIC_REALITY_USDC_ARBITRATOR", proxy);
    const {client, wallet} = setup();
    const casualTier = USDC_BOND_TIERS.find((t) => t.id === "casual")!;
    expect(casualTier.minBondUnits).toBe(1_000_000n);
    await createQuestion(client, wallet, { ...question, minBond: casualTier.minBondUnits });
    const {uo} = wallet.sendUserOperation.mock.calls[0][0];
    expect(uo).toMatchObject({target: REALITY_USDC, value: 0n});
    expect(decodeFunctionData({abi: getRealityEthABI(), data: uo.data})).toEqual({
      functionName: "askQuestionWithMinBondERC20",
      args: [0n, "Event?", proxy, 600, 0, 1n, 1_000_000n, 0n],
    });
  });

  it("formats Reality.eth Base USDC question verification URLs", () => {
    const url = buildRealityDappQuestionUrl(zeroHash);
    expect(url).toBe(
      `https://reality.eth.link/app/index.html#!/network/8453/contract/${REALITY_USDC}/question/${REALITY_USDC}-${zeroHash}`,
    );
  });

  it("batches only the shortfall and sends no ETH", async () => {
    const {client, wallet} = setup(200000n);
    await submitAnswer(client, wallet, answer);
    const [approval, action] = wallet.sendUserOperation.mock.calls[0][0].uo;
    expect(approval).toMatchObject({target: BASE_USDC, value: 0n});
    expect(decodeFunctionData({abi: erc20Abi, data: approval.data}).args).toEqual([REALITY_USDC, 800000n]);
    expect(action).toMatchObject({target: REALITY_USDC, value: 0n});
    expect(decodeFunctionData({abi: getRealityEthABI(), data: action.data})).toEqual({
      functionName: "submitAnswerERC20", args: [zeroHash, zeroHash, 500000n, 1000000n],
    });
  });

  it("skips an unnecessary approval", async () => {
    const {client, wallet} = setup(0n, 1000000n);
    await submitAnswer(client, wallet, answer);
    expect(wallet.sendUserOperation.mock.calls[0][0].uo.target).toBe(REALITY_USDC);
  });

  it("finds legacy markets only after an empty USDC mapping", async () => {
    const {client} = setup();
    vi.mocked(client.readContract).mockResolvedValueOnce([zeroHash,address,0,0]).mockResolvedValueOnce([zeroHash,address,0,120]);
    expect((await readMarket(client, zeroHash)).token).toBe("ETH");
    expect(vi.mocked(client.readContract).mock.calls.map(([call]) => call.address)).toEqual([REALITY_USDC,REALITY_ETH]);
  });

  it("passes claim hashes in reverse order, beginning with the previous hash", () => {
    const entry = {user: address, answer: zeroHash, ts: 1n, is_commitment: false, history_hash: "0x01", bond: 1n} as const;
    const result = buildClaimWinningsParams([entry, {...entry, history_hash: "0x02", bond: 2n}]);
    expect(result.bonds).toEqual([2n,1n]);
    expect(result.history_hashes).toEqual(["0x01",zeroHash]);
  });
});
