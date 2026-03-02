export interface EtherscanSource {
  language: string;
  sources: Record<string, { content: string }>;
  settings?: Record<string, unknown>;
}

export interface VerifiedContract {
  contractName: string;
  compilerVersion: string;
  sources: Record<string, { content: string }>;
  deployTimestamp?: number;
}

interface EtherscanApiResponse {
  status: string;
  message: string;
  result: EtherscanSourceResult[];
}

interface EtherscanSourceResult {
  SourceCode: string;
  ABI: string;
  ContractName: string;
  CompilerVersion: string;
  OptimizationUsed: string;
  Runs: string;
  ConstructorArguments: string;
  EVMVersion: string;
  Library: string;
  LicenseType: string;
  Proxy: string;
  Implementation: string;
  SwarmSource: string;
}

interface EtherscanCreationResult {
  contractAddress: string;
  contractCreator: string;
  txHash: string;
  blockNumber?: string;
  timestamp?: string;
}

const BASE_URL = 'https://api.etherscan.io/v2/api';

/**
 * Parse the SourceCode field from Etherscan into a normalized sources map.
 *
 * Etherscan returns source code in 3 formats:
 * 1. Standard JSON Input (most common for multi-file): starts with `{{` — strip outer braces, parse JSON
 * 2. JSON object (single braces): file paths as keys
 * 3. Plain Solidity string: store under ContractName.sol
 */
function parseSourceCode(
  raw: string,
  contractName: string,
): Record<string, { content: string }> {
  const trimmed = raw.trim();

  // Format 1: Standard JSON Input — wrapped in double braces {{...}}
  if (trimmed.startsWith('{{')) {
    const inner = trimmed.slice(1, -1);
    const parsed = JSON.parse(inner) as EtherscanSource;
    return parsed.sources;
  }

  // Format 2: JSON object with file paths as keys
  if (trimmed.startsWith('{')) {
    try {
      const parsed = JSON.parse(trimmed) as Record<string, { content: string }>;
      // Verify it looks like a sources map (values have content property)
      const firstValue = Object.values(parsed)[0];
      if (firstValue && typeof firstValue === 'object' && 'content' in firstValue) {
        return parsed;
      }
    } catch {
      // Not valid JSON, fall through to plain string
    }
  }

  // Format 3: Plain Solidity string
  return {
    [`${contractName}.sol`]: { content: trimmed },
  };
}

/**
 * Fetch verified source code for a contract address using Etherscan v2 API.
 */
export async function fetchVerifiedSource(
  address: string,
  chainId: number,
  apiKey: string,
): Promise<Omit<VerifiedContract, 'deployTimestamp'>> {
  const url = new URL(BASE_URL);
  url.searchParams.set('chainid', String(chainId));
  url.searchParams.set('module', 'contract');
  url.searchParams.set('action', 'getsourcecode');
  url.searchParams.set('address', address);
  url.searchParams.set('apikey', apiKey);

  const response = await fetch(url.toString());
  if (!response.ok) {
    throw new Error(`Etherscan API error: ${response.status} ${response.statusText}`);
  }

  const data = (await response.json()) as EtherscanApiResponse;
  if (data.status !== '1' || !data.result?.length) {
    throw new Error(`Etherscan API error: ${data.message}`);
  }

  const result = data.result[0];
  if (!result.SourceCode) {
    throw new Error(`Contract ${address} is not verified on chain ${chainId}`);
  }

  const sources = parseSourceCode(result.SourceCode, result.ContractName);

  return {
    contractName: result.ContractName,
    compilerVersion: result.CompilerVersion,
    sources,
  };
}

/**
 * Fetch the deployment timestamp for a contract address.
 * Uses getcontractcreation which returns the timestamp directly.
 */
export async function fetchDeployTimestamp(
  address: string,
  chainId: number,
  apiKey: string,
): Promise<number> {
  const creationUrl = new URL(BASE_URL);
  creationUrl.searchParams.set('chainid', String(chainId));
  creationUrl.searchParams.set('module', 'contract');
  creationUrl.searchParams.set('action', 'getcontractcreation');
  creationUrl.searchParams.set('contractaddresses', address);
  creationUrl.searchParams.set('apikey', apiKey);

  const creationResponse = await fetch(creationUrl.toString());
  if (!creationResponse.ok) {
    throw new Error(`Etherscan API error: ${creationResponse.status}`);
  }

  const creationData = (await creationResponse.json()) as {
    status: string;
    message: string;
    result: EtherscanCreationResult[];
  };

  if (creationData.status !== '1' || !creationData.result?.length) {
    throw new Error(`Could not find creation tx for ${address}: ${creationData.message}`);
  }

  const result = creationData.result[0];

  // The v2 API returns timestamp directly in the creation response
  if (result.timestamp) {
    return parseInt(result.timestamp, 10);
  }

  // Fallback: look up the block timestamp via the tx hash
  const txUrl = new URL(BASE_URL);
  txUrl.searchParams.set('chainid', String(chainId));
  txUrl.searchParams.set('module', 'proxy');
  txUrl.searchParams.set('action', 'eth_getTransactionByHash');
  txUrl.searchParams.set('txhash', result.txHash);
  txUrl.searchParams.set('apikey', apiKey);

  const txResponse = await fetch(txUrl.toString());
  if (!txResponse.ok) {
    throw new Error(`Etherscan API error: ${txResponse.status}`);
  }

  const txData = (await txResponse.json()) as {
    result: { blockNumber: string };
  };

  const blockUrl = new URL(BASE_URL);
  blockUrl.searchParams.set('chainid', String(chainId));
  blockUrl.searchParams.set('module', 'proxy');
  blockUrl.searchParams.set('action', 'eth_getBlockByNumber');
  blockUrl.searchParams.set('tag', txData.result.blockNumber);
  blockUrl.searchParams.set('boolean', 'false');
  blockUrl.searchParams.set('apikey', apiKey);

  const blockResponse = await fetch(blockUrl.toString());
  if (!blockResponse.ok) {
    throw new Error(`Etherscan API error: ${blockResponse.status}`);
  }

  const blockData = (await blockResponse.json()) as {
    result: { timestamp: string };
  };

  return parseInt(blockData.result.timestamp, 16);
}

/**
 * Fetch verified source and deploy timestamp in one call.
 */
export async function fetchContract(
  address: string,
  chainId: number,
  apiKey: string,
): Promise<VerifiedContract> {
  const [source, deployTimestamp] = await Promise.all([
    fetchVerifiedSource(address, chainId, apiKey),
    fetchDeployTimestamp(address, chainId, apiKey).catch(() => undefined),
  ]);

  return {
    ...source,
    deployTimestamp,
  };
}
