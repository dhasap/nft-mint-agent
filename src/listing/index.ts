import { ethers, Contract, Wallet } from 'ethers';
import { Config, CHAIN_IDS } from '../config';
import { WalletManager } from '../wallet';
import axios from 'axios';

const APPROVAL_ABI = [
  'function setApprovalForAll(address operator, bool approved)',
  'function isApprovedForAll(address owner, address operator) view returns (bool)',
];

// Seaport 1.6 (same address on every supported EVM chain). OpenSea listings use
// Seaport 1.6 with OpenSea's conduit, so NFTs must be approved for the CONDUIT,
// not for Seaport itself.
const SEAPORT_1_6 = '0x0000000000000068F116a894984e2DB1123eB395';
const OPENSEA_CONDUIT_KEY = '0x0000007b02230091a7ed01230072f7006a004d60a8d4e71d599b8104250f0000';
const OPENSEA_CONDUIT = '0x1E0049783F008A0085193E00003D00cd54003c71';
const SEAPORT_CHAINS = new Set([1, 8453, 10, 137, 42161]);
const SEAPORT_ABI = ['function getCounter(address offerer) view returns (uint256)'];

export interface ListResult {
  walletIndex: number;
  walletAddress: string;
  contractAddress: string;
  tokenId: string;
  success: boolean;
  listingUrl: string | null;
  error: string | null;
  priceEth: string;
  cancelUrl?: string | null;
}

export class AutoLister {
  private config: Config;
  private walletManager: WalletManager;

  constructor(config: Config, walletManager: WalletManager) {
    this.config = config;
    this.walletManager = walletManager;
  }

  async approveSeaport(contractAddress: string, walletIndex: number): Promise<{
    success: boolean;
    txHash: string | null;
    error: string | null;
  }> {
    const chainId = this.walletManager.getChainId();
    if (!SEAPORT_CHAINS.has(chainId)) return { success: false, txHash: null, error: `Seaport not supported on chain ${chainId}` };
    const operator = OPENSEA_CONDUIT;

    const walletInfo = this.walletManager.getWallet(walletIndex);
    if (!walletInfo) return { success: false, txHash: null, error: `Wallet ${walletIndex} not found` };

    try {
      const nft = new Contract(contractAddress, APPROVAL_ABI, walletInfo.nonceManager);
      const isApproved = await nft.isApprovedForAll(walletInfo.address, operator);
      if (isApproved) return { success: true, txHash: null, error: null };

      // BUG FIX: honor DRY_RUN here too. approveSeaport is reachable directly
      // (and via the approve_seaport tool), so it must not broadcast a real
      // setApprovalForAll tx when the user asked for a simulation.
      if (this.config.dryRun) {
        return { success: true, txHash: '0x_dry_run', error: null };
      }

      const tx = await nft.setApprovalForAll(operator, true);
      await tx.wait(1);
      return { success: true, txHash: tx.hash, error: null };
    } catch (err: any) {
      return { success: false, txHash: null, error: err.message?.slice(0, 200) };
    }
  }

  async batchApprove(contractAddress: string): Promise<{ walletIndex: number; success: boolean; error: string | null }[]> {
    const results = [];
    for (const wi of this.walletManager.getAllWallets()) {
      const res = await this.approveSeaport(contractAddress, wi.index);
      results.push({ walletIndex: wi.index, success: res.success, error: res.error });
    }
    return results;
  }

  async listNFT(params: {
    contractAddress: string;
    tokenId: string;
    priceEth: string;
    walletIndex: number;
    expirationHours?: number;
  }): Promise<ListResult> {
    const { contractAddress, tokenId, priceEth, walletIndex, expirationHours = 168 } = params;

    const walletInfo = this.walletManager.getWallet(walletIndex);
    if (!walletInfo) throw new Error(`Wallet ${walletIndex} not found`);

    const chainName = this.config.chain || 'ethereum';
    const manualUrl = `https://opensea.io/assets/${chainName}/${contractAddress}/${tokenId}`;

    const result: ListResult = {
      walletIndex, walletAddress: walletInfo.address,
      contractAddress, tokenId, success: false,
      listingUrl: null, error: null, priceEth,
      cancelUrl: null,
    };

    if (this.config.dryRun) {
      result.success = true;
      result.listingUrl = `[DRY RUN] Would list at ${priceEth} ETH`;
      return result;
    }

    try {
      const chainId = this.walletManager.getChainId();

      // Approve first
      const approveResult = await this.approveSeaport(contractAddress, walletIndex);
      if (!approveResult.success) throw new Error(`Approval failed: ${approveResult.error}`);

      // BUG-002 FIX: Implement EIP-712 signing for Seaport orders
      // List via OpenSea API v2 with proper EIP-712 signed order
      if (this.config.openseaApiKey) {
        const listed = await this.createSignedListingViaAPI(
          contractAddress, tokenId, priceEth, walletInfo, expirationHours, chainId
        );
        if (listed) {
          result.success = true;
          result.listingUrl = `https://opensea.io/assets/${chainName}/${contractAddress}/${tokenId}`;
          result.cancelUrl = `https://opensea.io/account/listings`;
          return result;
        }
      }

      // Fallback: provide manual URL
      result.error = 'API listing failed (no API key or signing error). Manual listing required on OpenSea.';
      result.listingUrl = manualUrl;
      result.cancelUrl = manualUrl;
    } catch (err: any) {
      result.error = err.message?.slice(0, 200) || 'Unknown error';
      result.listingUrl = manualUrl;
      result.cancelUrl = manualUrl;
    }
    return result;
  }

  /**
   * Look up the collection's REQUIRED fees (OpenSea + creator) for a contract.
   * OpenSea rejects listings that omit required fee consideration items.
   */
  private async getRequiredFees(chainName: string, contractAddress: string): Promise<{ bps: bigint; recipient: string }[]> {
    const headers = { 'X-API-KEY': this.config.openseaApiKey };
    const c = await axios.get(`https://api.opensea.io/api/v2/chain/${chainName}/contract/${contractAddress}`, { headers, timeout: 20000 });
    const slug = c.data?.collection;
    if (!slug) return [];
    const col = await axios.get(`https://api.opensea.io/api/v2/collections/${slug}`, { headers, timeout: 20000 });
    const fees: any[] = Array.isArray(col.data?.fees) ? col.data.fees : [];
    return fees
      .filter(f => f && f.required && /^0x[a-fA-F0-9]{40}$/.test(String(f.recipient || '')))
      .map(f => ({ bps: BigInt(Math.round(Number(f.fee) * 100)), recipient: ethers.getAddress(f.recipient) }))
      .filter(f => f.bps > 0n);
  }

  /**
   * Create a signed Seaport 1.6 listing via the OpenSea API v2
   * (POST /api/v2/orders/{chain}/seaport/listings).
   */
  private async createSignedListingViaAPI(
    contractAddress: string,
    tokenId: string,
    priceEth: string,
    walletInfo: { address: string; wallet: Wallet },
    expirationHours: number,
    chainId: number,
  ): Promise<boolean> {
    try {
      const priceWei = ethers.parseEther(priceEth);
      const startTime = Math.floor(Date.now() / 1000);
      const expirationTime = startTime + (expirationHours * 3600);
      const chainName = this.config.chain || 'ethereum';

      // Required fees come out of the sale price; the seller gets the rest.
      const fees = await this.getRequiredFees(chainName, contractAddress);
      const feeItems = fees.map(f => {
        const amount = (priceWei * f.bps) / 10000n;
        return {
          itemType: 0, token: ethers.ZeroAddress, identifierOrCriteria: '0',
          startAmount: amount.toString(), endAmount: amount.toString(), recipient: f.recipient,
        };
      });
      const feeTotal = feeItems.reduce((acc, i) => acc + BigInt(i.startAmount), 0n);
      if (feeTotal >= priceWei) throw new Error('Required fees exceed the listing price');
      const sellerAmount = (priceWei - feeTotal).toString();

      const seaport = new Contract(SEAPORT_1_6, SEAPORT_ABI, this.walletManager.getProvider());
      const counter: bigint = await seaport.getCounter(walletInfo.address);

      const consideration = [
        {
          itemType: 0, token: ethers.ZeroAddress, identifierOrCriteria: '0',
          startAmount: sellerAmount, endAmount: sellerAmount, recipient: walletInfo.address,
        },
        ...feeItems,
      ];

      const orderParameters = {
        offerer: walletInfo.address,
        zone: ethers.ZeroAddress,
        offer: [{
          itemType: 2, // ERC721
          token: contractAddress,
          identifierOrCriteria: tokenId,
          startAmount: '1',
          endAmount: '1',
        }],
        consideration,
        orderType: 0, // FULL_OPEN
        startTime: String(startTime),
        endTime: String(expirationTime),
        zoneHash: ethers.ZeroHash,
        salt: BigInt(ethers.hexlify(ethers.randomBytes(32))).toString(),
        conduitKey: OPENSEA_CONDUIT_KEY,
        totalOriginalConsiderationItems: consideration.length,
        counter: counter.toString(),
      };

      const domain = {
        name: 'Seaport',
        version: '1.6',
        chainId,
        verifyingContract: SEAPORT_1_6,
      };

      // EIP-712 types for Seaport OrderComponents (counter is part of the typehash).
      const types = {
        OrderComponents: [
          { name: 'offerer', type: 'address' },
          { name: 'zone', type: 'address' },
          { name: 'offer', type: 'OfferItem[]' },
          { name: 'consideration', type: 'ConsiderationItem[]' },
          { name: 'orderType', type: 'uint8' },
          { name: 'startTime', type: 'uint256' },
          { name: 'endTime', type: 'uint256' },
          { name: 'zoneHash', type: 'bytes32' },
          { name: 'salt', type: 'uint256' },
          { name: 'conduitKey', type: 'bytes32' },
          { name: 'counter', type: 'uint256' },
        ],
        OfferItem: [
          { name: 'itemType', type: 'uint8' },
          { name: 'token', type: 'address' },
          { name: 'identifierOrCriteria', type: 'uint256' },
          { name: 'startAmount', type: 'uint256' },
          { name: 'endAmount', type: 'uint256' },
        ],
        ConsiderationItem: [
          { name: 'itemType', type: 'uint8' },
          { name: 'token', type: 'address' },
          { name: 'identifierOrCriteria', type: 'uint256' },
          { name: 'startAmount', type: 'uint256' },
          { name: 'endAmount', type: 'uint256' },
          { name: 'recipient', type: 'address' },
        ],
      };

      // totalOriginalConsiderationItems is sent to the API but is not part of the signed struct.
      const { totalOriginalConsiderationItems, ...signedComponents } = orderParameters;
      const signature = await walletInfo.wallet.signTypedData(domain, types, signedComponents);

      const response = await axios.post(
        `https://api.opensea.io/api/v2/orders/${chainName}/seaport/listings`,
        { parameters: orderParameters, signature, protocol_address: SEAPORT_1_6 },
        {
          headers: {
            'X-API-KEY': this.config.openseaApiKey,
            'Content-Type': 'application/json',
          },
          timeout: 30000,
        }
      );
      return response.status === 200 || response.status === 201;
    } catch (err: any) {
      console.error(`OpenSea API listing error: ${err.response?.status ?? ''} ${err.response?.data ? JSON.stringify(err.response.data).slice(0, 300) : err.message}`);
      return false;
    }
  }

  // BUG-012 FIX: batch_list_nfts now does dry-run validation before executing
  async batchListNFTs(items: {
    contractAddress: string;
    tokenId: string;
    priceEth: string;
    walletIndex: number;
  }[]): Promise<ListResult[]> {
    // Pre-validation: check all items have valid wallets
    const validationErrors: ListResult[] = [];
    for (const item of items) {
      const walletInfo = this.walletManager.getWallet(item.walletIndex);
      if (!walletInfo) {
        const chainName = this.config.chain || 'ethereum';
        validationErrors.push({
          walletIndex: item.walletIndex,
          walletAddress: '',
          contractAddress: item.contractAddress,
          tokenId: item.tokenId,
          success: false,
          listingUrl: null,
          error: `Wallet ${item.walletIndex} not found. Cancel and retry with valid wallet index.`,
          priceEth: item.priceEth,
          cancelUrl: `https://opensea.io/assets/${chainName}/${item.contractAddress}/${item.tokenId}`,
        });
      }
    }

    if (validationErrors.length > 0) {
      return validationErrors;
    }

    const results: ListResult[] = [];
    for (const item of items) {
      try {
        const res = await this.listNFT(item);
        results.push(res);
      } catch (err: any) {
        const chainName = this.config.chain || 'ethereum';
        results.push({
          walletIndex: item.walletIndex,
          walletAddress: this.walletManager.getWallet(item.walletIndex)?.address || '',
          contractAddress: item.contractAddress,
          tokenId: item.tokenId,
          success: false, listingUrl: null,
          error: err.message?.slice(0, 200), priceEth: item.priceEth,
          cancelUrl: `https://opensea.io/assets/${chainName}/${item.contractAddress}/${item.tokenId}`,
        });
      }
    }
    return results;
  }
}
