# Privacy Policy — SafeGate SIMOPS

**Effective Date:** December 2, 2026  
**Publisher:** Patricio Martinez (SafeGate SIMOPS)  
**Platform:** Atlassian Forge (*Runs on Atlassian* eligible)

## 1. Overview

SafeGate SIMOPS is an Atlassian Forge application for Jira Cloud that provides deterministic Simultaneous Operations (SIMOPS) conflict detection, Permit-to-Work (PTW) checklists, and read-only Atlassian MCP safety tools.

SafeGate SIMOPS runs **100% inside Atlassian's Forge infrastructure**. The app operates with **zero external servers, zero external egress, zero third-party analytics, and zero external LLM API calls**.

## 2. Data Processed and Stored

SafeGate SIMOPS requests only the minimum Forge scopes required to operate:
- `read:jira-work` — to read Jira issue metadata, project context, Issue Security Level visibility, and user permissions for permit governance.
- `read:jira-user` — to resolve human-readable Jira `displayName` values for safety audit comments and the Configuration Audit Log.
- `write:jira-work` — to synchronize deterministic safety labels, structured `safegate.simops` issue properties, and permit audit comments on Jira issues.
- `storage:app` — to store facility zone topologies, permit schedules, hazard parameters, checklist completions, and configuration audit entries inside **Atlassian Forge Hosted Storage (KVS)**.

All data remains within your Atlassian Cloud tenant and Atlassian-managed Forge storage. No customer data, Jira issue content, or user profile information is transmitted to, copied to, or stored on any external server operated by the publisher or third parties.

## 3. Personal Data

SafeGate SIMOPS stores Atlassian `accountId` identifiers strictly inside Atlassian-managed Forge Hosted Storage (`storage:app`) to enforce Four-Eyes Separation of Duties and preserve Permit-to-Work approval, revocation, and configuration accountability. Human-readable Jira display names (not raw `accountId` strings) are written to Jira audit comments, the Control Room Configuration Audit Log, and read-only MCP responses. The app does not collect email addresses, passwords, payment data, or behavioral tracking telemetry, and does not transfer personal data outside Atlassian Cloud.

## 4. Atlassian MCP Tools

When an Atlassian site administrator explicitly enables external MCP tool exposure for SafeGate SIMOPS in `admin.atlassian.com`, only **read-only** safety query tools (`check-permit-safety`, `find-safe-window`, `get-site-safety-briefing`) are exposed over Atlassian's official OAuth 2.1 MCP gateway (`mcp.atlassian.com`). All requests remain subject to the authenticated user's Jira permissions and Issue Security Levels.

## 5. Data Retention and Deletion

All application data is stored within Atlassian Forge Hosted Storage scoped to your Jira site installation. Active permits can be cancelled/revoked from the SafeGate issue panel (cancelled records are retained in Forge storage for audit traceability); demo datasets can be replaced by a Project Admin from the Control Room. When a site administrator uninstalls SafeGate SIMOPS, Atlassian handles lifecycle cleanup of Forge app storage in accordance with Atlassian Cloud's data retention policies.

## 6. Security

- Deterministic TypeScript safety engine executing inside Atlassian's sandboxed Forge runtime (`nodejs24.x`).
- Zero external network egress configured in `manifest.yml`.
- Authorization checks enforced against Jira issue and project permissions before mutations.

## 7. Contact

For privacy or support questions regarding SafeGate SIMOPS, please contact the publisher via the customer support contact listed on the Atlassian installation page.
