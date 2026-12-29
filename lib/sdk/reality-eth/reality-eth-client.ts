import { getContract, getAddress, isAddress, zeroAddress, type Address, type PublicClient } from "viem";
import abi from "@reality.eth/contracts/abi/solc-0.8.6/RealityETH_ERC20-3.2.abi.json";
import { REALITY_USDC, REALITY_ETH, REALITY_ETH_KLEROS_USDC_BASE } from "./market-token";

export const REALITY_ETH_KLEROS_ORACLE_BASE = "0x05295972F75cFeE7fE66E6BDDC0435c9Fd083D18";
export const REALITY_ETH_KLEROS_PRECOG_BASE = "0xd04f24364687dBD6db67D2101faE59e91a6e605B";
export { REALITY_ETH_KLEROS_USDC_BASE };

export function usdcArbitrator(): Address | null {
  const envRaw = process.env.NEXT_PUBLIC_REALITY_USDC_ARBITRATOR;
  if (envRaw !== undefined) {
    const raw = envRaw.trim();
    if (!raw || !isAddress(raw)) return null;
    const address = getAddress(raw);
    const excluded = [
      zeroAddress,
      REALITY_ETH_KLEROS_ORACLE_BASE,
      REALITY_ETH_KLEROS_PRECOG_BASE,
      REALITY_USDC,
      REALITY_ETH,
    ];
    return excluded.some((a) => a.toLowerCase() === address.toLowerCase()) ? null : address;
  }
  return getAddress(REALITY_ETH_KLEROS_USDC_BASE);
}

export function getCanonicalRealityEthArbitratorAddress(): Address {
  const proxy = usdcArbitrator();
  if (!proxy) throw new Error("USDC market creation is waiting for the Kleros proxy on Base.");
  return proxy;
}

export function getRealityEthContractAddress(): Address {
  return REALITY_USDC;
}

export function getRealityEthABI(): any[] {
  return abi;
}

// The state getters, claims and withdrawal share the same ABI on both deployments.
export function getRealityEthContract(publicClient: PublicClient, address: Address = REALITY_USDC) {
  return getContract({ address, abi: getRealityEthABI(), client: publicClient });
}

export function getDefaultTokenTicker() {
  return "USDC";
}
