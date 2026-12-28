// Farmer workflow states and the settlement pipeline stages, with the legal
// transitions. Enforced in the services so an out-of-order call is refused.

const FARMER = {
  DRAFT: 'DRAFT',
  SUBMITTED: 'SUBMITTED',
  VERIFIED: 'VERIFIED',
  APPROVED: 'APPROVED',
  RETURNED: 'RETURNED',
};

const STAGE = {
  PROCESSING: 'PROCESSING',
  ALLOCATED: 'ALLOCATED',
  RESERVED: 'RESERVED',
  COLLECTION_CONFIRMED: 'COLLECTION_CONFIRMED',
  EXECUTED: 'EXECUTED',
  WALLET: 'WALLET',
};

// Which stage a call may advance from.
const STAGE_FROM = {
  allocate: [STAGE.PROCESSING],
  reserve: [STAGE.ALLOCATED],
  confirmCollection: [STAGE.RESERVED],
  execute: [STAGE.COLLECTION_CONFIRMED], // the collection gate
};

module.exports = { FARMER, STAGE, STAGE_FROM };
