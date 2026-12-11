const SEED_RESET_TABLES = [
  'ReportSchedule', 'Notification', 'AuditLog', 'RevokedToken', 'PipelineStage', 'EmailTemplate',
  'CustomValue', 'CustomRecord', 'CustomField', 'CustomEntity',
  'QuoteLineItem', 'Quote', 'Product',
  'EstimateLineItem', 'Estimate',
  'SequenceEnrollment', 'Sequence',
  'Attachment', 'CallLog', 'EmailMessage',
  'Activity', 'Task', 'Expense', 'Invoice', 'Contract', 'Project',
  'Deal', 'Ticket', 'Campaign', 'AutomationRule', 'Integration',
  'Webhook', 'ApiKey', 'Touchpoint', 'Contact',
  'UserRole', 'RolePermission', 'Role',
  'User', 'Currency',
  'Subscription', 'SubscriptionPlan', 'Tenant',
];

module.exports = { SEED_RESET_TABLES };
