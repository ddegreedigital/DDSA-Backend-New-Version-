// The six roles, in the canonical DDSA model. The login is just an account
// handle; the role carries the permissions.
//
//   login             role         DDSA name
//   agent          -> agent        Field Agent
//   agric.teamlead -> team_lead    Team Lead   (first-line review / roll-up)
//   agric.grouplead-> group_lead   Group Lead  (approver above the Team Lead)
//   ops.admin      -> ops_admin    DDSA Operations / Admin (GAM)
//   agric.sponsor  -> sponsor_bank Sponsor Bank / Partner
//   agric.offtaker -> offtaker     Offtaker

module.exports = {
  AGENT: 'agent',
  TEAM_LEAD: 'team_lead',
  GROUP_LEAD: 'group_lead',
  OPS_ADMIN: 'ops_admin',
  SPONSOR: 'sponsor_bank',
  OFFTAKER: 'offtaker',
};
