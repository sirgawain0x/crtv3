// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "../../script/DeployBaseUnlock.s.sol";

interface IERC20Minimal {
    function balanceOf(address account) external view returns (uint256);
    function approve(address spender, uint256 amount) external returns (bool);
    function transfer(address to, uint256 amount) external returns (bool);
    function transferFrom(address from, address to, uint256 amount) external returns (bool);
}

interface VmTest {
    function startPrank(address sender) external;
    function stopPrank() external;
    function prank(address sender) external;
    function expectRevert() external;
    function load(address target, bytes32 slot) external view returns (bytes32);
    function store(address target, bytes32 slot, bytes32 value) external;
}

contract MockUSDC {
    string public name = "USD Coin";
    string public symbol = "USDC";
    uint8 public decimals = 6;
    uint256 public totalSupply;

    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;

    function mint(address to, uint256 amount) external {
        balanceOf[to] += amount;
        totalSupply += amount;
    }

    function approve(address spender, uint256 amount) external returns (bool) {
        allowance[msg.sender][spender] = amount;
        return true;
    }

    function transfer(address to, uint256 amount) external returns (bool) {
        require(balanceOf[msg.sender] >= amount, "INSUFFICIENT_BALANCE");
        balanceOf[msg.sender] -= amount;
        balanceOf[to] += amount;
        return true;
    }

    function transferFrom(address from, address to, uint256 amount) external returns (bool) {
        require(balanceOf[from] >= amount, "INSUFFICIENT_BALANCE");
        require(allowance[from][msg.sender] >= amount, "INSUFFICIENT_ALLOWANCE");
        allowance[from][msg.sender] -= amount;
        balanceOf[from] -= amount;
        balanceOf[to] += amount;
        return true;
    }
}

/**
 * @notice Tests sovereign UnlockV14 + PublicLockV15 + 3 Creative Pass locks deployment.
 *
 * Offline run:
 *   forge test --match-contract BaseUnlockDeploymentTest -vv
 *
 * Base mainnet fork run:
 *   forge test --match-contract BaseUnlockDeploymentTest --fork-url $BASE_RPC_URL -vv
 */
contract BaseUnlockDeploymentTest is DeployBaseUnlock {
    VmTest internal constant vmTest = VmTest(address(uint160(uint256(keccak256("hevm cheat code")))));

    DeployBaseUnlock.DeploymentResult internal res;
    IERC20Minimal internal usdc;

    address internal deployer;
    address internal buyer;
    address internal referrer;
    address internal attacker;

    function setUp() public {
        deployer = address(uint160(uint256(keccak256("crtv-deployer"))));
        buyer = address(uint160(uint256(keccak256("crtv-buyer"))));
        referrer = address(uint160(uint256(keccak256("crtv-referrer"))));
        attacker = address(uint160(uint256(keccak256("crtv-attacker"))));

        if (BASE_USDC.code.length > 0) {
            usdc = IERC20Minimal(BASE_USDC);
        } else {
            usdc = IERC20Minimal(address(new MockUSDC()));
        }

        DeployBaseUnlock.DeployConfig memory cfg = DeployBaseUnlock.DeployConfig({
            deployer: deployer,
            safeOwner: BASE_SAFE,
            usdc: address(usdc),
            weth: BASE_WETH,
            globalBaseTokenURI: "https://tv.creativeplatform.xyz/api/membership/metadata/"
        });

        vmTest.startPrank(deployer);
        res = deployWithConfig(cfg);
        vmTest.stopPrank();
    }

    function test_deploymentInvariantsAndSafeSovereignty() public {
        IUnlockV14 unlock = IUnlockV14(res.unlock);
        assertEqAddr(unlock.owner(), BASE_SAFE, "Unlock owner must be Base Safe");
        assertEqAddr(IUnlockV14(res.unlockImpl).owner(), BASE_SAFE, "Unlock impl owner must be Base Safe");
        assertEqAddr(IProxyAdmin(res.proxyAdmin).owner(), res.unlock, "ProxyAdmin owner must be Unlock");
        require(unlock.publicLockLatestVersion() == 15, "Latest lock version must be 15");
        assertEqAddr(unlock.publicLockAddress(), res.publicLockImpl, "Default lock template mismatch");
        require(unlock.protocolFee() == 0, "Protocol fee must be 0");

        address[3] memory locks = [res.creatorLock, res.proLock, res.brandLock];
        for (uint256 i = 0; i < locks.length; i++) {
            IPublicLockV15 lock = IPublicLockV15(locks[i]);
            assertEqAddr(lock.owner(), BASE_SAFE, "Lock convenience owner must be Base Safe");
            require(lock.isLockManager(BASE_SAFE), "Safe must be lock manager");
            require(lock.hasRole(KEY_GRANTER_ROLE, BASE_SAFE), "Safe must be key granter");
            require(!lock.isLockManager(deployer), "Deployer must not remain lock manager");
            require(!lock.hasRole(KEY_GRANTER_ROLE, deployer), "Deployer must not remain key granter");
            require(!lock.isLockManager(address(this)), "Test contract must not be lock manager");
        }

        // Implementation and factory initializers must be permanently locked.
        vmTest.prank(attacker);
        vmTest.expectRevert();
        unlock.initialize(attacker);

        vmTest.prank(attacker);
        vmTest.expectRevert();
        IUnlockV14(res.unlockImpl).__initializeOwnable(attacker);

        vmTest.prank(attacker);
        vmTest.expectRevert();
        IPublicLockV15(res.publicLockImpl).initialize(
            payable(attacker),
            30 days,
            address(usdc),
            1,
            100,
            "Hijacked"
        );
    }

    function test_endToEndUsdcPurchaseMatchesAppCalldata() public {
        _fundUsdc(buyer, 2_000_000_000); // 2,000 USDC

        address[3] memory locks = [res.creatorLock, res.proLock, res.brandLock];
        uint256[3] memory prices = [uint256(10_000_000), uint256(100_000_000), uint256(1_000_000_000)];

        for (uint256 i = 0; i < locks.length; i++) {
            address lockAddr = locks[i];
            uint256 price = prices[i];

            _purchaseKey(buyer, lockAddr, price, referrer, abi.encode("member@example.com"));

            IPublicLockV15 lock = IPublicLockV15(lockAddr);
            require(lock.getHasValidKey(buyer), "Buyer should hold valid key");
            require(lock.balanceOf(buyer) == 1, "Buyer balance should be 1");
            uint256 tokenId = lock.tokenOfOwnerByIndex(buyer, 0);
            require(tokenId == 1, "First tokenId should be 1");
            require(
                lock.keyExpirationTimestampFor(tokenId) >= block.timestamp + 30 days,
                "Expiration must be >= 30 days"
            );
            require(usdc.balanceOf(lockAddr) == price, "Lock USDC balance must equal full price");

            string memory expectedUri = string.concat(
                "https://tv.creativeplatform.xyz/api/membership/metadata/",
                _toLowerHex(lockAddr),
                "/1"
            );
            require(
                keccak256(bytes(lock.tokenURI(1))) == keccak256(bytes(expectedUri)),
                "tokenURI mismatch"
            );
        }
    }

    function test_safeCanWithdrawAllUsdcAndUnauthorizedCannot() public {
        _fundUsdc(buyer, 2_000_000_000);

        _purchaseKey(buyer, res.creatorLock, 10_000_000, referrer, abi.encode("a@creativeplatform.xyz"));
        _purchaseKey(buyer, res.proLock, 100_000_000, referrer, abi.encode("b@creativeplatform.xyz"));
        _purchaseKey(buyer, res.brandLock, 1_000_000_000, referrer, abi.encode("c@creativeplatform.xyz"));

        address[2] memory unauthorized = [attacker, deployer];
        for (uint256 i = 0; i < unauthorized.length; i++) {
            address actor = unauthorized[i];

            vmTest.startPrank(actor);
            vmTest.expectRevert();
            IPublicLockV15(res.creatorLock).withdraw(address(usdc), payable(actor), 0);

            vmTest.expectRevert();
            IPublicLockV15(res.creatorLock).updateKeyPricing(1, address(usdc));

            vmTest.expectRevert();
            IPublicLockV15(res.creatorLock).setLockMetadata("Hacked", "HACK", "https://evil.example/");

            vmTest.expectRevert();
            IPublicLockV15(res.creatorLock).grantRole(LOCK_MANAGER_ROLE, actor);

            vmTest.expectRevert();
            IPublicLockV15(res.creatorLock).setOwner(actor);

            vmTest.expectRevert();
            IUnlockV14(res.unlock).addLockTemplate(address(0x1234), 16);

            vmTest.expectRevert();
            IUnlockV14(res.unlock).transferOwnership(actor);

            vmTest.expectRevert();
            IUnlockV14(res.unlock).upgradeLock(payable(res.creatorLock), 16);
            vmTest.stopPrank();
        }

        uint256 safeBefore = usdc.balanceOf(BASE_SAFE);
        vmTest.startPrank(BASE_SAFE);
        IPublicLockV15(res.creatorLock).withdraw(address(usdc), payable(BASE_SAFE), 0);
        IPublicLockV15(res.proLock).withdraw(address(usdc), payable(BASE_SAFE), 0);
        IPublicLockV15(res.brandLock).withdraw(address(usdc), payable(BASE_SAFE), 0);
        vmTest.stopPrank();

        uint256 safeAfter = usdc.balanceOf(BASE_SAFE);
        require(safeAfter - safeBefore == 1_110_000_000, "Safe should receive 100% of lock USDC");
        require(usdc.balanceOf(res.creatorLock) == 0, "Creator lock should be empty after withdraw");
        require(usdc.balanceOf(res.proLock) == 0, "Pro lock should be empty after withdraw");
        require(usdc.balanceOf(res.brandLock) == 0, "Brand lock should be empty after withdraw");
    }

    function test_maxKeysPerAddressEnforcedAtFour() public {
        _fundUsdc(buyer, 100_000_000); // 100 USDC

        for (uint256 i = 0; i < 4; i++) {
            _purchaseKey(buyer, res.creatorLock, 10_000_000, referrer, abi.encode("multi@creativeplatform.xyz"));
        }
        require(IPublicLockV15(res.creatorLock).balanceOf(buyer) == 4, "Buyer should hold 4 keys");

        vmTest.startPrank(buyer);
        usdc.approve(res.creatorLock, 10_000_000);

        uint256[] memory values = new uint256[](1);
        values[0] = 10_000_000;
        address[] memory recipients = new address[](1);
        recipients[0] = buyer;
        address[] memory referrers = new address[](1);
        referrers[0] = referrer;
        address[] memory keyManagers = new address[](1);
        keyManagers[0] = buyer;
        bytes[] memory data = new bytes[](1);
        data[0] = abi.encode("fifth@creativeplatform.xyz");

        vmTest.expectRevert();
        IPublicLockV15(res.creatorLock).purchase(values, recipients, referrers, keyManagers, data);
        vmTest.stopPrank();
    }

    function test_safeCanCreateAdditionalFutureLock() public {
        bytes memory initData = abi.encodeWithSignature(
            "initialize(address,uint256,address,uint256,uint256,string)",
            BASE_SAFE,
            30 days,
            address(usdc),
            50_000_000,
            type(uint256).max,
            "Creative VIP Pass"
        );

        vmTest.prank(BASE_SAFE);
        address futureLock = IUnlockV14(res.unlock).createUpgradeableLock(initData);

        (bool deployed,,) = IUnlockV14(res.unlock).locks(futureLock);
        require(deployed, "Future lock must be registered on Unlock factory");
        assertEqAddr(IPublicLockV15(futureLock).unlockProtocol(), res.unlock, "Future lock unlock link mismatch");
        require(IPublicLockV15(futureLock).isLockManager(BASE_SAFE), "Safe must manage future lock");
        require(IPublicLockV15(futureLock).keyPrice() == 50_000_000, "Future lock price mismatch");
    }

    function _purchaseKey(
        address _buyer,
        address _lockAddr,
        uint256 _price,
        address _referrer,
        bytes memory _dataPayload
    ) internal {
        vmTest.startPrank(_buyer);
        usdc.approve(_lockAddr, _price);

        uint256[] memory values = new uint256[](1);
        values[0] = _price;
        address[] memory recipients = new address[](1);
        recipients[0] = _buyer;
        address[] memory referrers = new address[](1);
        referrers[0] = _referrer;
        address[] memory keyManagers = new address[](1);
        keyManagers[0] = _buyer;
        bytes[] memory data = new bytes[](1);
        data[0] = _dataPayload;

        IPublicLockV15(_lockAddr).purchase(values, recipients, referrers, keyManagers, data);
        vmTest.stopPrank();
    }

    function _fundUsdc(address to, uint256 amount) internal {
        if (address(usdc) != BASE_USDC) {
            MockUSDC(address(usdc)).mint(to, amount);
            return;
        }
        // FiatTokenV2_2 stores balances in a mapping slot (typically slot 9 on Base USDC).
        for (uint256 slot = 0; slot < 30; slot++) {
            bytes32 key = keccak256(abi.encode(to, slot));
            bytes32 prev = vmTest.load(BASE_USDC, key);
            vmTest.store(BASE_USDC, key, bytes32(amount));
            if (usdc.balanceOf(to) == amount) {
                return;
            }
            vmTest.store(BASE_USDC, key, prev);
        }
        revert("BaseUnlockDeploymentTest: unable to set Base USDC balance");
    }

    function assertEqAddr(address actual, address expected, string memory message) internal pure {
        require(actual == expected, message);
    }
}
