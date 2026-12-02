# Session workspace scope v1

**Owner:** G0DC0D3 session runtime. **Contract:** [`session-workspace-scope.v1.json`](../schemas/session-workspace-scope.v1.json) (canonical structural schema). **Tracking:** #29; used by #26 and #27. The first implementation is a contract, root inspector and owner confirmation helper. It is not wired into the product and does not grant filesystem access.

## Record and compatibility

The intended field is server-owned session state. A missing record means the existing managed copy; any present but invalid or unknown-version record fails closed. A copy record never carries a client-selected primary path: that comes from existing server-managed task state. A live record holds the canonical absolute path, access level, and directory identity captured at selection. Device, inode and birth time are decimal strings so serialization does not round identifiers. Do not accept the record itself as an approval request or allow an agent to construct or replace it. The owner endpoint must construct it after confirmation, from the verified directory and access bound to that confirmation. The process-local helper binds a preview to the target session, primary/extra slot, root identity and access for five minutes. It consumes a confirmation before rechecking identity so concurrent submissions cannot reuse it. Endpoints must still authenticate the owner, check the session lifecycle and any saved access ceiling, and atomically apply the confirmed change.

`extras` contains active grants only, never the saved directory catalog. The first version rejects duplicate or overlapping roots, including overlap with the primary. A saved choice should default to read-only; selecting it in the session and explicitly approving any write access are separate operations. Revoke the session grant rather than editing the catalog to simulate revocation.

Action approvals and network grants do not belong to this record. They continue to have separate owners and lifecycles. Tests in [`session-workspace-scope.test.mjs`](../test/session-workspace-scope.test.mjs) cover valid persisted-record round trips and invalid versions, fields, overlapping roots, and changed directory identities.

## Projection, enforcement and remaining gates

The intended consumers are task persistence, the file broker, command sandbox, lifecycle operations, and a read-only desktop/CLI view. The projection returns effective root paths and access levels, not identity internals. Revalidation is a precondition, not a security boundary: the execution site still needs race-safe path binding for access or sandbox setup, and must deny unsupported operations. The application must supply its protected roots; root validation alone does not exclude protected descendants from an allowed project. File tools and subprocesses must apply those exclusions independently of the action approval and network controls.

Before exposing a live mode or extra grants, verify broker and sandbox enforcement, revoke access held by active subprocesses, and ensure cleanup never touches live paths. A serialized round trip tests record compatibility, not end-to-end restart or UI parity. No existing session behavior changes until integration lands.
