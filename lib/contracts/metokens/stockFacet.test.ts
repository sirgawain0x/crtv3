import { describe, expect, it } from 'vitest';
import { decodeAbiParameters, getAddress, size, slice } from 'viem';
import {
  BASE_AERODROME_SLIPSTREAM_STOCK_SWAP_ADAPTER,
  BASE_AERO_B20_USDC_TICK_SPACING,
  BASE_AERO_DAI_USDC_TICK_SPACING,
  BASE_AERO_GHO_USDC_TICK_SPACING,
  BASE_AMDC_ADDRESS,
  BASE_DROMOS_SLIPSTREAM_SWAP_ROUTER,
  BASE_GOOGLC_ADDRESS,
  BASE_MSFTC_ADDRESS,
  BASE_NFLXC_ADDRESS,
  BASE_NOWC_ADDRESS,
  BASE_ORCLC_ADDRESS,
  BASE_PLTRC_ADDRESS,
  BASE_UNIV3_USDS_USDC_POOL_FEE,
  KNOWN_BASE_B20_STOCKS,
  encodeAeroDaiStockSwapData,
  encodeAeroGhoStockSwapData,
  encodeAeroSingleHopSwapData,
  encodeUniV3UsdsStockSwapData,
} from './stockFacet';
import { USDC_TOKEN_ADDRESSES } from '@/lib/contracts/USDCToken';
import { USDS_TOKEN_ADDRESSES } from '@/lib/contracts/USDSToken';
import { GHO_TOKEN_ADDRESSES } from '@/lib/contracts/GHOToken';
import { DAI_TOKEN_ADDRESSES } from '@/lib/contracts/DAIToken';

describe('stockFacet Base Mainnet constants & swapData encoders', () => {
  it('lists all 18 unique Base B20 stocks and the live Aero Slipstream adapter', () => {
    expect(KNOWN_BASE_B20_STOCKS).toHaveLength(18);
    const uniqueLower = new Set(KNOWN_BASE_B20_STOCKS.map((a) => a.toLowerCase()));
    expect(uniqueLower.size).toBe(18);

    for (const addr of [
      BASE_ORCLC_ADDRESS,
      BASE_AMDC_ADDRESS,
      BASE_PLTRC_ADDRESS,
      BASE_NFLXC_ADDRESS,
      BASE_NOWC_ADDRESS,
    ]) {
      expect(uniqueLower.has(addr.toLowerCase())).toBe(true);
      expect(getAddress(addr)).toBe(addr);
    }

    expect(getAddress(BASE_AERODROME_SLIPSTREAM_STOCK_SWAP_ADAPTER)).toBe(
      '0x864fd96DE2328171130F69f5818cD4a3cb7Db415'
    );
    expect(getAddress(BASE_DROMOS_SLIPSTREAM_SWAP_ROUTER)).toBe(
      '0x9Ee35Bf1bd69a03c6F0393582030fCe8Bb93D418'
    );
  });

  it('encodes 32-byte single-hop swapData matching AerodromeSlipstreamStockSwapAdapter abi.decode(swapData, (int24))', () => {
    const swapData = encodeAeroSingleHopSwapData();
    expect(size(swapData)).toBe(32);

    const [decodedTickSpacing] = decodeAbiParameters([{ type: 'int24' }], swapData);
    expect(decodedTickSpacing).toBe(BASE_AERO_B20_USDC_TICK_SPACING);

    expect(() => encodeAeroSingleHopSwapData(0)).toThrow();
    expect(() => encodeAeroSingleHopSwapData(-10)).toThrow();
  });

  it('encodes 66-byte 2-hop GHO <-> Stock packed Slipstream path (buy and sell)', () => {
    const gho = getAddress(GHO_TOKEN_ADDRESSES.base);
    const usdc = getAddress(USDC_TOKEN_ADDRESSES.base);
    const stock = getAddress(BASE_GOOGLC_ADDRESS);

    // Buy: GHO (20B) | int24(1) (3B) | USDC (20B) | int24(10) (3B) | Stock (20B)
    const buyPath = encodeAeroGhoStockSwapData(stock, 'buy');
    expect(size(buyPath)).toBe(66);
    expect((size(buyPath) - 20) % 23).toBe(0);
    expect(getAddress(slice(buyPath, 0, 20))).toBe(gho);
    expect(Number(BigInt(slice(buyPath, 20, 23)))).toBe(BASE_AERO_GHO_USDC_TICK_SPACING);
    expect(getAddress(slice(buyPath, 23, 43))).toBe(usdc);
    expect(Number(BigInt(slice(buyPath, 43, 46)))).toBe(BASE_AERO_B20_USDC_TICK_SPACING);
    expect(getAddress(slice(buyPath, 46, 66))).toBe(stock);

    // Sell: Stock (20B) | int24(10) (3B) | USDC (20B) | int24(1) (3B) | GHO (20B)
    const sellPath = encodeAeroGhoStockSwapData(stock, 'sell');
    expect(size(sellPath)).toBe(66);
    expect(getAddress(slice(sellPath, 0, 20))).toBe(stock);
    expect(Number(BigInt(slice(sellPath, 20, 23)))).toBe(BASE_AERO_B20_USDC_TICK_SPACING);
    expect(getAddress(slice(sellPath, 23, 43))).toBe(usdc);
    expect(Number(BigInt(slice(sellPath, 43, 46)))).toBe(BASE_AERO_GHO_USDC_TICK_SPACING);
    expect(getAddress(slice(sellPath, 46, 66))).toBe(gho);
  });

  it('encodes 66-byte 2-hop USDS <-> Stock packed UniV3 path (buy and sell)', () => {
    const usds = getAddress(USDS_TOKEN_ADDRESSES.base);
    const usdc = getAddress(USDC_TOKEN_ADDRESSES.base);
    const stock = getAddress(BASE_MSFTC_ADDRESS);
    const stockPoolFee = 3000;

    // Buy: USDS (20B) | uint24(500) (3B) | USDC (20B) | uint24(poolFee) (3B) | Stock (20B)
    const buyPath = encodeUniV3UsdsStockSwapData(stock, 'buy', stockPoolFee);
    expect(size(buyPath)).toBe(66);
    expect((size(buyPath) - 20) % 23).toBe(0);
    expect(getAddress(slice(buyPath, 0, 20))).toBe(usds);
    expect(Number(BigInt(slice(buyPath, 20, 23)))).toBe(BASE_UNIV3_USDS_USDC_POOL_FEE);
    expect(getAddress(slice(buyPath, 23, 43))).toBe(usdc);
    expect(Number(BigInt(slice(buyPath, 43, 46)))).toBe(stockPoolFee);
    expect(getAddress(slice(buyPath, 46, 66))).toBe(stock);

    // Sell: Stock (20B) | uint24(poolFee) (3B) | USDC (20B) | uint24(500) (3B) | USDS (20B)
    const sellPath = encodeUniV3UsdsStockSwapData(stock, 'sell', stockPoolFee);
    expect(size(sellPath)).toBe(66);
    expect(getAddress(slice(sellPath, 0, 20))).toBe(stock);
    expect(Number(BigInt(slice(sellPath, 20, 23)))).toBe(stockPoolFee);
    expect(getAddress(slice(sellPath, 23, 43))).toBe(usdc);
    expect(Number(BigInt(slice(sellPath, 43, 46)))).toBe(BASE_UNIV3_USDS_USDC_POOL_FEE);
    expect(getAddress(slice(sellPath, 46, 66))).toBe(usds);

    expect(() => encodeUniV3UsdsStockSwapData(stock, 'buy', 0)).toThrow();
  });

  it('encodes 66-byte 2-hop DAI <-> Stock packed Slipstream path (buy and sell)', () => {
    const dai = getAddress(DAI_TOKEN_ADDRESSES.base);
    const usdc = getAddress(USDC_TOKEN_ADDRESSES.base);
    const stock = getAddress(BASE_GOOGLC_ADDRESS);

    expect(dai).toBe('0x50c5725949A6F0c72E6C4a641F24049A917DB0Cb');

    // Buy: DAI (20B) | int24(1) (3B) | USDC (20B) | int24(10) (3B) | Stock (20B)
    const buyPath = encodeAeroDaiStockSwapData(stock, 'buy');
    expect(size(buyPath)).toBe(66);
    expect((size(buyPath) - 20) % 23).toBe(0);
    expect(getAddress(slice(buyPath, 0, 20))).toBe(dai);
    expect(Number(BigInt(slice(buyPath, 20, 23)))).toBe(BASE_AERO_DAI_USDC_TICK_SPACING);
    expect(getAddress(slice(buyPath, 23, 43))).toBe(usdc);
    expect(Number(BigInt(slice(buyPath, 43, 46)))).toBe(BASE_AERO_B20_USDC_TICK_SPACING);
    expect(getAddress(slice(buyPath, 46, 66))).toBe(stock);

    // Sell: Stock (20B) | int24(10) (3B) | USDC (20B) | int24(1) (3B) | DAI (20B)
    const sellPath = encodeAeroDaiStockSwapData(stock, 'sell');
    expect(size(sellPath)).toBe(66);
    expect(getAddress(slice(sellPath, 0, 20))).toBe(stock);
    expect(Number(BigInt(slice(sellPath, 20, 23)))).toBe(BASE_AERO_B20_USDC_TICK_SPACING);
    expect(getAddress(slice(sellPath, 23, 43))).toBe(usdc);
    expect(Number(BigInt(slice(sellPath, 43, 46)))).toBe(BASE_AERO_DAI_USDC_TICK_SPACING);
    expect(getAddress(slice(sellPath, 46, 66))).toBe(dai);

    expect(() =>
      encodeAeroDaiStockSwapData(stock, 'buy', { daiUsdcTickSpacing: 0 })
    ).toThrow();
  });
});
