// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

// Shared types for BurseVault and BurseFactory.

uint8 constant KIND_SCHOOL = 0;
uint8 constant KIND_EXAMS = 1;
uint8 constant KIND_UNIVERSITY = 2;

uint8 constant ROLE_GUARDIAN = 0;
uint8 constant ROLE_CHILD = 1;

// Mode flags. CLASSICAL_SUNSET and QDAY can both be set.
uint8 constant MODE_CLASSICAL_SUNSET = 1;
uint8 constant MODE_QDAY = 2;
uint8 constant MODE_RELEASED = 4;
uint8 constant MODE_RETIRED = 8;
uint8 constant MODE_MIGRATED = 16;

// Last Key actions.
uint8 constant LK_ENTER_QDAY = 1;
uint8 constant LK_REMOVE_INSTITUTION = 2;
uint8 constant LK_MIGRATE = 3;
uint8 constant LK_CHILD_COME_OF_AGE_QDAY = 4;

struct Stage {
    uint8 kind; // KIND_*
    uint16 fromAge;
    uint16 toAge;
    uint16 periodsPerYear;
    uint128 capPerPeriod;
}

struct LastKeyState {
    bytes32 commitment;
    bytes32 pkSeed;
    uint32 generation;
}

struct Config {
    address token;
    address registry;
    address parent;
    address child;
    address agent;
    uint64 birthTime;
    uint64 secondsPerYear; // 31,557,600 in production; 60 in the demo vault
    uint64 classicalSunset; // 1 Jan 2031 (NIST IR 8547: classical signatures deprecated after 2030)
    uint16 purposeUntilAge; // default 25
    bool revocable;
    address floatAccount;
    uint128 floatPerPeriod;
    uint128 stipendPerMonth;
    Stage[] stages;
    LastKeyState guardianKey;
    LastKeyState childKey;
}

struct PlaybookRule {
    address payee; // a registered institution, or the child (stipend)
    address payout; // fixed at signing
    uint128 amountPerPeriod;
    uint8 stageIndex;
    uint32 firstPeriod;
    uint32 lastPeriod;
}

/// What a successor vault inherits on migration (invariant 9).
struct Inherit {
    address predecessor;
    address guardian;
    bool handedOver;
    bool purposeEnded;
    uint8 mode; // QDAY is kept: a successor of a Q-Day vault is a Q-Day vault
    uint64 qdayAt;
    uint64 playbookSetAt; // the original signing time, so an old Playbook stays eligible
    bytes32 playbookTextHash;
    PlaybookRule[] playbook;
    address[] institutions;
}

struct Invoice {
    address vault;
    address school;
    bytes32 studentRef; // keccak(childAccount | schoolSalt): the school's reference, not the child's name
    uint8 stage;
    uint32 periodIndex;
    uint128 amount;
    uint64 dueAt;
    bytes32 itemsHash; // hash of the sealed line items and attachments
    uint64 nonce;
}

struct Attestation {
    address vault;
    address university;
    bytes32 studentRef;
    uint64 graduatedAt;
    uint64 nonce;
}
