// SPDX-License-Identifier: Apache-2.0
pragma solidity ^0.8.24;

/// @title GaussiaMatch
/// @notice Reference Solidity implementation of the hashes in gaussia-match SPEC.md (draft v0).
/// @dev A library, not a deployed contract. It exists so the TypeScript encodings can be checked
///      against the EVM, and so a future on-chain verifier can reuse it. Nothing here is deployed.
library GaussiaMatch {
    /// @notice keccak256("gaussia.vote.v0"): separates vote commitments from result commitments.
    bytes32 internal constant VOTE_DOMAIN = keccak256("gaussia.vote.v0");

    error FindersNotSorted();
    error NoFinders();
    error BadChoice();

    /// @notice commit = keccak256(abi.encode(jobId, resultHash, wallet, salt)). SPEC.md "Result commitment".
    function commitHash(bytes32 jobId, bytes32 resultHash, address wallet, bytes32 salt)
        internal
        pure
        returns (bytes32)
    {
        return keccak256(abi.encode(jobId, resultHash, wallet, salt));
    }

    /// @notice Does (jobId, resultHash, wallet, salt) open `commit`?
    function verifyReveal(bytes32 commit, bytes32 jobId, bytes32 resultHash, address wallet, bytes32 salt)
        internal
        pure
        returns (bool)
    {
        return commit == commitHash(jobId, resultHash, wallet, salt);
    }

    /// @notice Assignment score. Lowest scores are selected. SPEC.md "Node assignment".
    function nodeScore(bytes32 seed, bytes32 jobId, address wallet) internal pure returns (uint256) {
        return uint256(keccak256(abi.encode(seed, jobId, wallet)));
    }

    /// @notice Vote commitment. choice: 1 transit, 2 not_transit, 3 unsure. SPEC.md "Sealed votes".
    function voteCommitHash(bytes32 signalId, uint8 choice, address voter, bytes32 salt)
        internal
        pure
        returns (bytes32)
    {
        if (choice == 0 || choice > 3) revert BadChoice();
        return keccak256(abi.encode(VOTE_DOMAIN, signalId, choice, voter, salt));
    }

    /// @notice Candidate seal. period/epoch/depth are fixed point x 1e9; finders strictly ascending.
    ///         SPEC.md "Sealed candidates".
    function candidateHash(uint64 tic, uint256 period, uint256 epoch, uint256 depth, address[] memory finders)
        internal
        pure
        returns (bytes32)
    {
        if (finders.length == 0) revert NoFinders();
        for (uint256 i = 1; i < finders.length; i++) {
            if (uint160(finders[i]) <= uint160(finders[i - 1])) revert FindersNotSorted();
        }
        return keccak256(abi.encode(tic, period, epoch, depth, finders));
    }
}
