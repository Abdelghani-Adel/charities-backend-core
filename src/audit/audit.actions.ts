/**
 * Everything the audit log records, in the groups its page filters by. The web
 * app has a label for each (audit.action in its locales).
 */
export const AUDIT_ACTIONS = {
  requests: [
    'indigent_request.submitted',
    'indigent_request.resubmitted',
    'indigent_request.approved',
    'indigent_request.rejected',
    'indigent_request.changes_requested',
    'aid_request.submitted',
    'aid_request.resubmitted',
    'aid_request.approved',
    'aid_request.rejected',
    'aid_request.changes_requested',
  ],
  indigents: ['indigent.created', 'indigent.updated'],
  aid: ['aid.recorded', 'aid.corrected', 'aid.cancelled'],
  distributions: [
    'distribution.created',
    'distribution.updated',
    'distribution.people_added',
    'distribution.people_removed',
    'distribution.reason_given',
    'distribution.closed',
    'distribution.cancelled',
    'distribution.reopened',
  ],
  abuse: [
    'abuse_report.submitted',
    'abuse_report.confirmed',
    'abuse_report.rejected',
    'abuse_report.withdrawn',
    'indigent.flagged',
    'indigent.unflagged',
  ],
  fundraising: [
    'fundraising_case.created',
    'fundraising_case.updated',
    'fundraising_case.closed',
    'fundraising_case.cancelled',
    'contribution.recorded',
    'contribution.cancelled',
  ],
  charities: [
    'charity.created',
    'charity.updated',
    'charity.suspended',
    'charity.activated',
  ],
  users: [
    'user.created',
    'user.updated',
    'user.permissions_changed',
    'user.activated',
    'user.deactivated',
  ],
  passwords: ['user.password_reset', 'auth.password_changed'],
  lists: [
    'district.created',
    'district.updated',
    'indigent_type.created',
    'indigent_type.updated',
    'aid_category.created',
    'aid_category.updated',
  ],
  sign_in: ['auth.login', 'auth.login_failed', 'auth.logout'],
} as const;

export type ActionGroup = keyof typeof AUDIT_ACTIONS;
export type AuditAction = (typeof AUDIT_ACTIONS)[ActionGroup][number];

export const ACTION_GROUPS = Object.keys(AUDIT_ACTIONS) as [ActionGroup];
