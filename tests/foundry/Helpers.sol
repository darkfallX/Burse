// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

// Shared by the Foundry suite: cheatcodes, real ML-DSA-87 and Last Key signatures through vm.ffi,
// and doubles for Diana's pqcVerify (0x0a01) and pqcKeyStatus (0x0a02).
// The Pqc library, FfiPqcVerify and KeyStatus are adapted from the builder's own Clainova repository
// (tests/foundry/Pqc.sol), as the rules require us to say.

interface Vm {
    function ffi(string[] calldata command) external view returns (bytes memory);
    function etch(address target, bytes calldata code) external;
    function warp(uint256 timestamp) external;
    function prank(address sender) external;
    function startPrank(address sender) external;
    function stopPrank() external;
    function expectRevert(bytes calldata message) external;
    function expectRevert() external;
    function assume(bool condition) external pure;
    function toString(bytes calldata value) external pure returns (string memory);
    function toString(bytes32 value) external pure returns (string memory);
    function toString(uint256 value) external pure returns (string memory);
    function label(address account, string calldata newLabel) external;
}

Vm constant VM = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));

library Pqc {
    function key(bytes32 seed) internal view returns (bytes memory) {
        string[] memory c = new string[](4);
        (c[0], c[1], c[2]) = ("node", "tests/foundry/pqc.mjs", "key");
        c[3] = VM.toString(seed);
        return VM.ffi(c);
    }

    /// One real ML-DSA-87 signature.
    function sign(bytes32 seed, bytes memory message) internal view returns (bytes memory) {
        string[] memory c = new string[](5);
        (c[0], c[1], c[2]) = ("node", "tests/foundry/pqc.mjs", "sign");
        (c[3], c[4]) = (VM.toString(seed), VM.toString(message));
        return VM.ffi(c);
    }

    function verify(bytes memory k, bytes memory sig, bytes memory message) internal view returns (bool) {
        string[] memory c = new string[](6);
        (c[0], c[1], c[2]) = ("node", "tests/foundry/pqc.mjs", "verify");
        (c[3], c[4], c[5]) = (VM.toString(k), VM.toString(sig), VM.toString(message));
        return abi.decode(VM.ffi(c), (bool));
    }
}

library Lk {
    function key(bytes32 seed, uint8 role, uint32 generation) internal view returns (bytes32 commitment, bytes32 pkSeed) {
        string[] memory c = new string[](6);
        (c[0], c[1], c[2], c[3]) = ("node", "tests/foundry/lastkey.mjs", "key", VM.toString(seed));
        (c[4], c[5]) = (VM.toString(uint256(role)), VM.toString(uint256(generation)));
        return abi.decode(VM.ffi(c), (bytes32, bytes32));
    }

    function sign(bytes32 seed, uint8 role, uint32 generation, bytes32 msgHash)
        internal
        view
        returns (bytes32 commitment, bytes32 pkSeed, bytes32[67] memory sig)
    {
        string[] memory c = new string[](7);
        (c[0], c[1], c[2], c[3]) = ("node", "tests/foundry/lastkey.mjs", "sign", VM.toString(seed));
        (c[4], c[5], c[6]) = (VM.toString(uint256(role)), VM.toString(uint256(generation)), VM.toString(msgHash));
        return abi.decode(VM.ffi(c), (bytes32, bytes32, bytes32[67]));
    }
}

/// pqcVerify (0x0a01) double that runs real FIPS-204 verification (the QoreChain pqc package).
contract FfiPqcVerify {
    function pqcVerify(bytes calldata key, bytes calldata signature, bytes calldata message) external view returns (bool) {
        return Pqc.verify(key, signature, message);
    }
}

/// pqcKeyStatus (0x0a02) double: the key each account registered.
contract KeyStatus {
    mapping(address => bytes) public keys;

    function set(address account, bytes calldata key) external {
        keys[account] = key;
    }

    function pqcKeyStatus(address account) external view returns (bool, uint8, bytes memory, bool) {
        bytes memory k = keys[account];
        return (k.length > 0, 1, k, k.length > 0);
    }
}

contract Token {
    string public constant symbol = "fUSD";
    uint8 public constant decimals = 6;
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;

    function mint(address to, uint256 amount) external {
        balanceOf[to] += amount;
    }

    function approve(address spender, uint256 amount) external returns (bool) {
        allowance[msg.sender][spender] = amount;
        return true;
    }

    function transfer(address to, uint256 amount) external returns (bool) {
        balanceOf[msg.sender] -= amount;
        balanceOf[to] += amount;
        return true;
    }

    function transferFrom(address from, address to, uint256 amount) external returns (bool) {
        allowance[from][msg.sender] -= amount;
        balanceOf[from] -= amount;
        balanceOf[to] += amount;
        return true;
    }
}
