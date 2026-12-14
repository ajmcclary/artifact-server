import {useEffect, useState} from "react";

import {api, type AdministeredMember} from "@/api/client";
import {
  Button, DataGrid, FieldGrid, Input, Modal, RecordPanel, Select, SlideOver, StatusPill, SurfaceState,
  type GridColumn,
} from "@/arkcase";
import {AddRecordButton, AdminStack, nativeInputAttributes, RequestFailure} from "./admin-parts.tsx";
import {AdminConsole, useAdminInspectorFullscreen} from "./admin-console.tsx";
import {admittedLabel, dateOrDash, dateTimeOrDash} from "./admin-areas.ts";
import {MemberGrants} from "./member-grants.tsx";
import {useSelectedRecord} from "./use-selected-record.ts";

interface MemberRow {
  readonly email: string;
  readonly id: string;
  readonly lastActive: string;
  readonly member: AdministeredMember;
  readonly name: string;
  readonly role: string;
  readonly status: "Active" | "Inactive";
}

const statusPill = (status: MemberRow["status"]) => (
  <StatusPill label={status} tone={status === "Active" ? "success" : "neutral"} />
);

const roleOptions = [
  {label: "Member", value: "member"},
  {label: "Administrator", value: "administrator"},
];

const memberActions = {
  active: {icon: "bi-person-dash", label: "Deactivate"},
  inactive: {icon: "bi-person-check", label: "Reactivate"},
} as const;

/** Administrator-only installation member lifecycle surface. */
export function MembersScreen() {
  const [members, setMembers] = useState<readonly AdministeredMember[]>([]);
  const [error, setError] = useState<Error | null>(null);
  const [loading, setLoading] = useState(true);
  const [pending, setPending] = useState(false);
  const [displayName, setDisplayName] = useState("");
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<"administrator" | "member">("member");
  const [admitOpen, setAdmitOpen] = useState(false);
  const [changingStatus, setChangingStatus] = useState<AdministeredMember | null>(null);

  const load = async () => {
    setLoading(true);
    setError(null);
    try {
      setMembers(await api.members());
    } catch (caught) {
      setError(caught instanceof Error ? caught : new Error("Member list failed."));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, []);

  const admit = async () => {
    setPending(true);
    setError(null);
    try {
      await api.admitMember(displayName, email, role);
      setDisplayName("");
      setEmail("");
      setRole("member");
      await load();
      setAdmitOpen(false);
    } catch (caught) {
      setError(caught instanceof Error ? caught : new Error("Member admission failed."));
    } finally {
      setPending(false);
    }
  };

  const changeStatus = async (member: AdministeredMember) => {
    const reactivate = member.status === "inactive";
    setPending(true);
    setError(null);
    try {
      await (reactivate ? api.reactivateMember(member.id) : api.deactivateMember(member.id));
      await load();
      setChangingStatus(null);
    } catch (caught) {
      setError(caught instanceof Error ? caught : new Error(
        reactivate ? "Member reactivation failed." : "Member deactivation failed.",
      ));
    } finally {
      setPending(false);
    }
  };

  const [selectedId, selectRecord] = useSelectedRecord();
  const fullscreen = useAdminInspectorFullscreen();
  const rows: MemberRow[] = members.map((member) => ({
    email: member.email,
    id: member.id,
    lastActive: dateOrDash(member.lastActiveAt),
    member,
    name: member.displayName,
    role: member.role === "administrator" ? "Administrator" : "Member",
    status: member.status === "active" ? "Active" : "Inactive",
  }));
  const columns: GridColumn<MemberRow>[] = [
    {field: "name", headerName: "Member", onCellClick: (row) => selectRecord(row.id), width: 220},
    {field: "email", headerName: "Email", type: "contact", width: 260},
    {field: "role", headerName: "Role", width: 140},
    {cellRenderer: (value: MemberRow["status"]) => statusPill(value), field: "status", headerName: "Status", width: 120},
    {field: "lastActive", headerName: "Last active", type: "date", width: 130},
  ];
  const selected = members.find((member) => member.id === selectedId) ?? null;
  const inspector = selected === null ? null : (
    <SlideOver
      footer={(
        <Button
          danger={selected.status === "active"}
          icon={memberActions[selected.status].icon}
          onClick={() => setChangingStatus(selected)}
          outline
          size="sm"
          variant="secondary"
        >
          {memberActions[selected.status].label}
        </Button>
      )}
      fullscreen={fullscreen}
      onClose={() => selectRecord(null)}
      subtitle={selected.email}
      title={selected.displayName}
      titleMeta={statusPill(selected.status === "active" ? "Active" : "Inactive")}
      width={360}
    >
      <FieldGrid
        columns={1}
        fields={[
          {label: "Role", value: selected.role === "administrator" ? "Administrator" : "Member"},
          {label: "Admitted", mono: true, value: dateTimeOrDash(selected.admittedAt)},
          {label: "Admitted by", value: admittedLabel(selected)},
          {label: "Last active", mono: true, value: dateTimeOrDash(selected.lastActiveAt)},
        ]}
      />
      {selected.role === "administrator" ? null : <MemberGrants key={selected.id} memberId={selected.id} />}
    </SlideOver>
  );
  const activeCount = members.filter((member) => member.status === "active").length;
  const reactivating = changingStatus?.status === "inactive";
  const statusAction = reactivating ? memberActions.inactive : memberActions.active;
  const statusActionTitle = `${statusAction.label} member`;

  return (
    <AdminConsole administrator area="members" inspector={inspector}>
      {error === null || admitOpen || changingStatus !== null
        ? null
        : <RequestFailure error={error} onRetry={() => void load()} />}
      {loading && members.length === 0 ? (
        <SurfaceState loadingTitle="Loading members" noun="members" phase="loading" skeleton={3} />
      ) : (
        <RecordPanel
          actions={<AddRecordButton label="Admit member" onClick={() => setAdmitOpen(true)} />}
          capAlign="center"
          label="Members"
          metaWrap
          subtitle={`${members.length} members · ${activeCount} active`}
        >
          <DataGrid
            ariaLabel="Members"
            columns={columns}
            quickFilter
            rowActions={(row: MemberRow) => [{
              ...memberActions[row.member.status],
              danger: row.member.status === "active",
              onClick: () => setChangingStatus(row.member),
            }]}
            rowActionsLabel={(row: MemberRow) => `Actions for ${row.name}`}
            rows={rows}
            selectable={false}
            statusBar={false}
          />
        </RecordPanel>
      )}
      <Modal
        fullscreenBelow={768}
        icon="bi-person-plus"
        inertSiblings
        onClose={() => setAdmitOpen(false)}
        open={admitOpen}
        portal
        primaryAction={{
          disabled: pending || displayName.trim() === "" || email.trim() === "",
          label: pending ? "Admitting…" : "Admit member",
          onClick: () => void admit(),
        }}
        subtitle="Admit one person to this installation. Every active member can open every project."
        title="Admit member"
      >
        <AdminStack>
          {error === null ? null : <RequestFailure error={error} />}
          <Input
            {...nativeInputAttributes({maxLength: 200})}
            label="Display name"
            onChange={(event) => setDisplayName(event.currentTarget.value)}
            size="sm"
            value={displayName}
          />
          <Input
            {...nativeInputAttributes({maxLength: 320})}
            label="Email"
            onChange={(event) => setEmail(event.currentTarget.value)}
            size="sm"
            type="email"
            value={email}
          />
          <Select
            helper="An administrator can also manage members, API keys, and public links."
            label="Role"
            onChange={(event) => {
              setRole(event.currentTarget.value === "administrator" ? "administrator" : "member");
            }}
            options={roleOptions}
            size="sm"
            value={role}
          />
        </AdminStack>
      </Modal>

      <Modal
        icon={statusAction.icon}
        inertSiblings
        onClose={() => setChangingStatus(null)}
        open={changingStatus !== null}
        portal
        primaryAction={{
          disabled: pending || changingStatus === null,
          label: pending ? (reactivating ? "Reactivating…" : "Deactivating…") : statusActionTitle,
          onClick: () => {
            if (changingStatus !== null) void changeStatus(changingStatus);
          },
          variant: reactivating ? "primary" : "danger",
        }}
        size="sm"
        subtitle={changingStatus === null
          ? ""
          : reactivating
            ? `${changingStatus.displayName} can sign in again with their existing role and project access. Revoked sessions and API keys stay revoked.`
            : `${changingStatus.displayName} will lose new browser sessions and API access. Existing artifact records and attribution remain unchanged.`}
        title={statusActionTitle}
      >
        {error === null ? null : <RequestFailure error={error} />}
      </Modal>
    </AdminConsole>
  );
}
