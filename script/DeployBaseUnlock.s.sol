// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "@openzeppelin/contracts/proxy/ERC1967/ERC1967Proxy.sol";

interface IUnlockV14 {
    function initialize(address _unlockOwner) external;
    function __initializeOwnable(address sender) external;
    function addLockTemplate(address impl, uint16 version) external;
    function setLockTemplate(address _publicLockAddress) external;
    function configUnlock(
        address _governanceToken,
        address _weth,
        uint256 _estimatedGasForPurchase,
        string calldata _symbol,
        string calldata _URI,
        uint256 _chainId
    ) external;
    function createUpgradeableLock(bytes memory data) external returns (address);
    function upgradeLock(address payable lockAddress, uint16 version) external returns (address);
    function transferOwnership(address newOwner) external;
    function owner() external view returns (address);
    function proxyAdminAddress() external view returns (address);
    function publicLockLatestVersion() external view returns (uint16);
    function publicLockAddress() external view returns (address);
    function publicLockImpls(uint16 _version) external view returns (address);
    function publicLockVersions(address _impl) external view returns (uint16);
    function protocolFee() external view returns (uint256);
    function globalTokenSymbol() external view returns (string memory);
    function globalBaseTokenURI() external view returns (string memory);
    function chainId() external view returns (uint256);
    function locks(address _lock)
        external
        view
        returns (bool deployed, uint256 totalSales, uint256 yieldedDiscountTokens);
}

interface IPublicLockV15 {
    function initialize(
        address payable _lockCreator,
        uint256 _expirationDuration,
        address _tokenAddress,
        uint256 _keyPrice,
        uint256 _maxNumberOfKeys,
        string calldata _lockName
    ) external;
    function updateLockConfig(
        uint256 _newExpirationDuration,
        uint256 _maxNumberOfKeys,
        uint256 _maxKeysPerAcccount
    ) external;
    function setLockMetadata(
        string calldata _lockName,
        string calldata _lockSymbol,
        string calldata _baseTokenURI
    ) external;
    function updateKeyPricing(uint256 _keyPrice, address _tokenAddress) external;
    function grantRole(bytes32 role, address account) external;
    function renounceRole(bytes32 role, address account) external;
    function renounceLockManager() external;
    function setOwner(address account) external;
    function owner() external view returns (address);
    function isLockManager(address account) external view returns (bool);
    function hasRole(bytes32 role, address account) external view returns (bool);
    function publicLockVersion() external pure returns (uint16);
    function unlockProtocol() external view returns (address);
    function keyPrice() external view returns (uint256);
    function tokenAddress() external view returns (address);
    function expirationDuration() external view returns (uint256);
    function maxNumberOfKeys() external view returns (uint256);
    function maxKeysPerAddress() external view returns (uint256);
    function name() external view returns (string memory);
    function symbol() external view returns (string memory);
    function tokenURI(uint256 _tokenId) external view returns (string memory);
    function purchase(
        uint256[] calldata _values,
        address[] calldata _recipients,
        address[] calldata _referrers,
        address[] calldata _keyManagers,
        bytes[] calldata _data
    ) external payable returns (uint256[] memory);
    function withdraw(address _tokenAddress, address payable _recipient, uint256 _amount) external;
    function getHasValidKey(address _user) external view returns (bool);
    function balanceOf(address _owner) external view returns (uint256);
    function tokenOfOwnerByIndex(address _owner, uint256 _index) external view returns (uint256);
    function keyExpirationTimestampFor(uint256 _tokenId) external view returns (uint256);
}

interface IProxyAdmin {
    function owner() external view returns (address);
}

interface VmUnlock {
    function addr(uint256 privateKey) external returns (address);
    function envOr(string calldata name, address defaultValue) external returns (address);
    function envOr(string calldata name, uint256 defaultValue) external returns (uint256);
    function envOr(string calldata name, string calldata defaultValue) external returns (string memory);
    function envOr(string calldata name, bool defaultValue) external returns (bool);
    function envAddress(string calldata name) external returns (address);
    function startBroadcast(uint256 privateKey) external;
    function startBroadcast(address signer) external;
    function stopBroadcast() external;
    function readFile(string calldata path) external view returns (string memory);
    function parseJsonBytes(string calldata json, string calldata key) external pure returns (bytes memory);
    function toString(address value) external pure returns (string memory);
    function toString(uint256 value) external pure returns (string memory);
    function createDir(string calldata path, bool recursive) external;
    function writeFile(string calldata path, string calldata data) external;
}

/**
 * @notice Deploys Creative TV's sovereign UnlockV14 factory, PublicLockV15 template,
 *         and 3 Creative Pass locks on Base, then hands over all ownership and lock
 *         management roles to our Base Safe multisig.
 *
 * Dry-run on Base fork (no broadcast):
 *   SKIP_WRITE_DEPLOYMENT=true UNLOCK_DEPLOYER_ADDRESS=0x000000000000000000000000000000000000dEaD \
 *     forge script script/DeployBaseUnlock.s.sol:DeployBaseUnlock \
 *     --fork-url "https://base-mainnet.g.alchemy.com/v2/${ALCHEMY_API_KEY}" -vv
 */
contract DeployBaseUnlock {
    VmUnlock internal constant vm = VmUnlock(address(uint160(uint256(keccak256("hevm cheat code")))));

    address public constant BASE_SAFE = 0xf46F1BA19A9280F752a451d0973b047D81c63D70;
    address public constant BASE_USDC = 0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913;
    address public constant BASE_WETH = 0x4200000000000000000000000000000000000006;

    string public constant UNLOCK_ARTIFACT_PATH =
        "node_modules/@unlock-protocol/contracts/dist/abis/Unlock/UnlockV14.json";
    string public constant PUBLIC_LOCK_ARTIFACT_PATH =
        "node_modules/@unlock-protocol/contracts/dist/abis/PublicLock/PublicLockV15.json";
    string public constant DEFAULT_GLOBAL_BASE_TOKEN_URI =
        "https://tv.creativeplatform.xyz/api/membership/metadata/";

    uint256 public constant LOCK_DURATION = 30 days;
    uint256 public constant MAX_KEYS_PER_ADDRESS = 4;

    uint256 public constant CREATOR_PRICE = 10_000_000; // 10 USDC (6 decimals)
    uint256 public constant PRO_PRICE = 100_000_000; // 100 USDC (6 decimals)
    uint256 public constant BRAND_PRICE = 1_000_000_000; // 1,000 USDC (6 decimals)

    bytes32 public constant LOCK_MANAGER_ROLE = keccak256("LOCK_MANAGER");
    bytes32 public constant KEY_GRANTER_ROLE = keccak256("KEY_GRANTER");

    struct DeployConfig {
        address deployer;
        address safeOwner;
        address usdc;
        address weth;
        string globalBaseTokenURI;
    }

    struct DeploymentResult {
        address unlock;
        address unlockImpl;
        address proxyAdmin;
        address publicLockImpl;
        address creatorLock;
        address proLock;
        address brandLock;
    }

    function run() external returns (DeploymentResult memory res) {
        uint256 pk = vm.envOr("DEPLOYER_PRIVATE_KEY", uint256(0));
        address deployer;
        if (pk != 0) {
            deployer = vm.addr(pk);
            vm.startBroadcast(pk);
        } else {
            deployer = vm.envAddress("UNLOCK_DEPLOYER_ADDRESS");
            vm.startBroadcast(deployer);
        }

        DeployConfig memory cfg = DeployConfig({
            deployer: deployer,
            safeOwner: vm.envOr("UNLOCK_OWNER_SAFE", BASE_SAFE),
            usdc: vm.envOr("UNLOCK_USDC_ADDRESS", BASE_USDC),
            weth: vm.envOr("UNLOCK_WETH_ADDRESS", BASE_WETH),
            globalBaseTokenURI: vm.envOr("UNLOCK_GLOBAL_BASE_TOKEN_URI", DEFAULT_GLOBAL_BASE_TOKEN_URI)
        });

        res = deployWithConfig(cfg);

        vm.stopBroadcast();

        if (!vm.envOr("SKIP_WRITE_DEPLOYMENT", false)) {
            _writeManifest(cfg, res);
        }
    }

    function deployWithConfig(DeployConfig memory cfg) public returns (DeploymentResult memory res) {
        require(cfg.deployer != address(0), "DeployBaseUnlock: zero deployer");
        require(cfg.safeOwner != address(0), "DeployBaseUnlock: zero safeOwner");
        require(cfg.usdc != address(0), "DeployBaseUnlock: zero usdc");
        require(cfg.weth != address(0), "DeployBaseUnlock: zero weth");
        require(_endsWithSlash(cfg.globalBaseTokenURI), "DeployBaseUnlock: URI must end with /");

        res.unlockImpl = _deployArtifact(UNLOCK_ARTIFACT_PATH);
        IUnlockV14(res.unlockImpl).__initializeOwnable(cfg.safeOwner);
        res.unlock = address(
            new ERC1967Proxy(
                res.unlockImpl,
                abi.encodeCall(IUnlockV14.initialize, (cfg.deployer))
            )
        );
        res.publicLockImpl = _deployArtifact(PUBLIC_LOCK_ARTIFACT_PATH);

        IUnlockV14 unlock = IUnlockV14(res.unlock);
        res.proxyAdmin = unlock.proxyAdminAddress();

        unlock.addLockTemplate(res.publicLockImpl, 15);
        unlock.setLockTemplate(res.publicLockImpl);
        unlock.configUnlock(address(0), cfg.weth, 0, "CRTV", cfg.globalBaseTokenURI, block.chainid);

        res.creatorLock = _deployAndHandoffLock(
            unlock,
            cfg,
            "Creative Creator Pass",
            "CRTV-CREATOR",
            CREATOR_PRICE
        );
        res.proLock = _deployAndHandoffLock(
            unlock,
            cfg,
            "Creative Professional Pass",
            "CRTV-PRO",
            PRO_PRICE
        );
        res.brandLock = _deployAndHandoffLock(
            unlock,
            cfg,
            "Creative Brand Pass",
            "CRTV-BRAND",
            BRAND_PRICE
        );

        unlock.transferOwnership(cfg.safeOwner);

        _verifyDeployment(cfg, res);
    }

    function _deployArtifact(string memory artifactPath) internal returns (address deployed) {
        string memory json = vm.readFile(artifactPath);
        bytes memory bytecode = vm.parseJsonBytes(json, ".bytecode");
        require(bytecode.length > 0, "DeployBaseUnlock: empty bytecode");
        assembly {
            deployed := create(0, add(bytecode, 0x20), mload(bytecode))
        }
        require(deployed != address(0), "DeployBaseUnlock: create failed");
    }

    function _deployAndHandoffLock(
        IUnlockV14 unlock,
        DeployConfig memory cfg,
        string memory lockName,
        string memory lockSymbol,
        uint256 keyPrice
    ) internal returns (address lockAddr) {
        bytes memory initData = abi.encodeWithSignature(
            "initialize(address,uint256,address,uint256,uint256,string)",
            cfg.deployer,
            LOCK_DURATION,
            cfg.usdc,
            keyPrice,
            type(uint256).max,
            lockName
        );
        lockAddr = unlock.createUpgradeableLock(initData);

        IPublicLockV15 lock = IPublicLockV15(lockAddr);
        lock.updateLockConfig(LOCK_DURATION, type(uint256).max, MAX_KEYS_PER_ADDRESS);
        lock.setLockMetadata(lockName, lockSymbol, "");

        // Grant Safe privileges and convenience ownership before renouncing deployer roles.
        lock.grantRole(LOCK_MANAGER_ROLE, cfg.safeOwner);
        lock.grantRole(KEY_GRANTER_ROLE, cfg.safeOwner);
        lock.setOwner(cfg.safeOwner);

        if (cfg.deployer != cfg.safeOwner) {
            lock.renounceRole(KEY_GRANTER_ROLE, cfg.deployer);
            lock.renounceLockManager();
        }
    }

    function _verifyDeployment(DeployConfig memory cfg, DeploymentResult memory res) internal view {
        require(res.unlockImpl != address(0), "DeployBaseUnlock: zero unlockImpl");
        require(IUnlockV14(res.unlockImpl).owner() == cfg.safeOwner, "DeployBaseUnlock: unlockImpl owner mismatch");
        IUnlockV14 unlock = IUnlockV14(res.unlock);
        require(unlock.owner() == cfg.safeOwner, "DeployBaseUnlock: unlock owner mismatch");
        require(res.proxyAdmin != address(0), "DeployBaseUnlock: zero proxyAdmin");
        require(IProxyAdmin(res.proxyAdmin).owner() == res.unlock, "DeployBaseUnlock: proxyAdmin owner mismatch");
        require(unlock.publicLockLatestVersion() == 15, "DeployBaseUnlock: version mismatch");
        require(unlock.publicLockAddress() == res.publicLockImpl, "DeployBaseUnlock: template mismatch");
        require(unlock.publicLockImpls(15) == res.publicLockImpl, "DeployBaseUnlock: impl mapping mismatch");
        require(unlock.protocolFee() == 0, "DeployBaseUnlock: protocolFee non-zero");
        require(unlock.chainId() == block.chainid, "DeployBaseUnlock: chainId mismatch");
        require(_strEq(unlock.globalTokenSymbol(), "CRTV"), "DeployBaseUnlock: global symbol mismatch");
        require(
            _strEq(unlock.globalBaseTokenURI(), cfg.globalBaseTokenURI),
            "DeployBaseUnlock: globalBaseTokenURI mismatch"
        );

        _verifyLock(res.creatorLock, cfg, res.unlock, "Creative Creator Pass", "CRTV-CREATOR", CREATOR_PRICE);
        _verifyLock(res.proLock, cfg, res.unlock, "Creative Professional Pass", "CRTV-PRO", PRO_PRICE);
        _verifyLock(res.brandLock, cfg, res.unlock, "Creative Brand Pass", "CRTV-BRAND", BRAND_PRICE);
    }

    function _verifyLock(
        address lockAddr,
        DeployConfig memory cfg,
        address unlockAddr,
        string memory expectedName,
        string memory expectedSymbol,
        uint256 expectedPrice
    ) internal view {
        IPublicLockV15 lock = IPublicLockV15(lockAddr);
        (bool isDeployed,,) = IUnlockV14(unlockAddr).locks(lockAddr);
        require(isDeployed, "DeployBaseUnlock: lock not registered");
        require(lock.publicLockVersion() == 15, "DeployBaseUnlock: lock version mismatch");
        require(lock.unlockProtocol() == unlockAddr, "DeployBaseUnlock: unlock link mismatch");
        require(lock.owner() == cfg.safeOwner, "DeployBaseUnlock: lock owner mismatch");
        require(lock.isLockManager(cfg.safeOwner), "DeployBaseUnlock: safe not lock manager");
        require(lock.hasRole(KEY_GRANTER_ROLE, cfg.safeOwner), "DeployBaseUnlock: safe not key granter");

        if (cfg.deployer != cfg.safeOwner) {
            require(!lock.isLockManager(cfg.deployer), "DeployBaseUnlock: deployer still lock manager");
            require(!lock.hasRole(KEY_GRANTER_ROLE, cfg.deployer), "DeployBaseUnlock: deployer still key granter");
        }

        require(lock.tokenAddress() == cfg.usdc, "DeployBaseUnlock: tokenAddress mismatch");
        require(lock.keyPrice() == expectedPrice, "DeployBaseUnlock: keyPrice mismatch");
        require(lock.expirationDuration() == LOCK_DURATION, "DeployBaseUnlock: duration mismatch");
        require(lock.maxNumberOfKeys() == type(uint256).max, "DeployBaseUnlock: maxNumberOfKeys mismatch");
        require(lock.maxKeysPerAddress() == MAX_KEYS_PER_ADDRESS, "DeployBaseUnlock: maxKeysPerAddress mismatch");
        require(_strEq(lock.name(), expectedName), "DeployBaseUnlock: lock name mismatch");
        require(_strEq(lock.symbol(), expectedSymbol), "DeployBaseUnlock: lock symbol mismatch");

        string memory expectedTokenUri = string.concat(cfg.globalBaseTokenURI, _toLowerHex(lockAddr), "/1");
        require(_strEq(lock.tokenURI(1), expectedTokenUri), "DeployBaseUnlock: tokenURI mismatch");
    }

    function _writeManifest(DeployConfig memory cfg, DeploymentResult memory res) internal {
        vm.createDir("deployments", true);
        string memory outPath = string.concat("deployments/base-unlock-", vm.toString(block.chainid), ".json");
        string memory json = string.concat(
            "{\n",
            '  "chainId": ',
            vm.toString(block.chainid),
            ",\n",
            '  "deployer": "',
            vm.toString(cfg.deployer),
            '",\n',
            '  "safeOwner": "',
            vm.toString(cfg.safeOwner),
            '",\n',
            '  "usdc": "',
            vm.toString(cfg.usdc),
            '",\n',
            '  "weth": "',
            vm.toString(cfg.weth),
            '",\n',
            '  "globalBaseTokenURI": "',
            cfg.globalBaseTokenURI,
            '",\n',
            '  "unlock": "',
            vm.toString(res.unlock),
            '",\n',
            '  "unlockImpl": "',
            vm.toString(res.unlockImpl),
            '",\n',
            '  "proxyAdmin": "',
            vm.toString(res.proxyAdmin),
            '",\n',
            '  "publicLockImpl": "',
            vm.toString(res.publicLockImpl),
            '",\n',
            '  "locks": {\n',
            '    "creator": "',
            vm.toString(res.creatorLock),
            '",\n',
            '    "pro": "',
            vm.toString(res.proLock),
            '",\n',
            '    "brand": "',
            vm.toString(res.brandLock),
            '"\n',
            "  }\n",
            "}\n"
        );
        vm.writeFile(outPath, json);
    }

    function _endsWithSlash(string memory s) internal pure returns (bool) {
        bytes memory b = bytes(s);
        return b.length > 0 && b[b.length - 1] == bytes1("/");
    }

    function _strEq(string memory a, string memory b) internal pure returns (bool) {
        return keccak256(bytes(a)) == keccak256(bytes(b));
    }

    function _toLowerHex(address account) internal pure returns (string memory) {
        bytes memory alphabet = "0123456789abcdef";
        bytes memory str = new bytes(42);
        str[0] = "0";
        str[1] = "x";
        uint160 value = uint160(account);
        for (uint256 i = 41; i >= 2; i--) {
            str[i] = alphabet[value & 0xf];
            value >>= 4;
            if (i == 2) break;
        }
        return string(str);
    }
}
