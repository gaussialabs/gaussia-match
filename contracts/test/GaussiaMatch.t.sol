// SPDX-License-Identifier: Apache-2.0
pragma solidity ^0.8.24;

import {GaussiaMatch} from "../src/GaussiaMatch.sol";

/// Hand-written checks. Parity with the TypeScript library is in Vectors.t.sol (generated).
contract GaussiaMatchTest {
    function testVoteDomain() public pure {
        require(GaussiaMatch.VOTE_DOMAIN == keccak256(bytes("gaussia.vote.v0")), "domain");
    }

    function testFuzzRevealOpensOnlyItsCommit(bytes32 job, bytes32 result, address wallet, bytes32 salt, bytes32 other)
        public
        pure
    {
        bytes32 c = GaussiaMatch.commitHash(job, result, wallet, salt);
        require(GaussiaMatch.verifyReveal(c, job, result, wallet, salt), "opens");
        if (other != salt) require(!GaussiaMatch.verifyReveal(c, job, result, wallet, other), "salt");
        if (other != result) require(!GaussiaMatch.verifyReveal(c, job, other, wallet, salt), "result");
        if (other != job) require(!GaussiaMatch.verifyReveal(c, other, result, wallet, salt), "job");
        address w2 = address(uint160(uint256(other)));
        if (w2 != wallet) require(!GaussiaMatch.verifyReveal(c, job, result, w2, salt), "wallet");
    }

    function testFuzzVoteDiffersFromResultCommit(bytes32 id, address who, bytes32 salt) public pure {
        bytes32 v = GaussiaMatch.voteCommitHash(id, 1, who, salt);
        require(v != GaussiaMatch.commitHash(id, bytes32(uint256(1)), who, salt), "domain separation");
    }

    function testRejectsBadChoice() public view {
        (bool ok,) = address(this).staticcall(abi.encodeCall(this.vote, (0)));
        require(!ok, "choice 0");
        (ok,) = address(this).staticcall(abi.encodeCall(this.vote, (4)));
        require(!ok, "choice 4");
    }

    function testRejectsUnsortedOrDuplicateFinders() public view {
        address[] memory f = new address[](2);
        f[0] = address(2);
        f[1] = address(1);
        (bool ok,) = address(this).staticcall(abi.encodeCall(this.candidate, (f)));
        require(!ok, "unsorted");
        f[1] = address(2);
        (ok,) = address(this).staticcall(abi.encodeCall(this.candidate, (f)));
        require(!ok, "duplicate");
        (ok,) = address(this).staticcall(abi.encodeCall(this.candidate, (new address[](0))));
        require(!ok, "empty");
    }

    // external wrappers so a revert can be observed with staticcall
    function vote(uint8 choice) external pure returns (bytes32) {
        return GaussiaMatch.voteCommitHash(bytes32(0), choice, address(1), bytes32(0));
    }

    function candidate(address[] memory finders) external pure returns (bytes32) {
        return GaussiaMatch.candidateHash(1, 1, 1, 1, finders);
    }
}
