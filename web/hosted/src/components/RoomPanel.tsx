import { useCallback, useEffect, useId, useMemo, useRef, useState, type FormEvent } from "react";
import { api } from "../api/client";
import { isApiError, type Invite, type Member, type Role, type RoomAuto, type RoomDetail } from "../api/types";
import { copyToClipboard } from "../lib/clipboard";
import { formatInviteRemaining } from "../lib/time";
import { formatErrorMessage, formatRoleLabel, validateRoomName } from "../lib/validation";
import { useApp } from "../state/AppContext";
import { Avatar } from "./Avatar";
import { CopyFallback } from "./CopyFallback";
import { RoomConcurrencySetting } from "./RoomConcurrencySetting";

type RoomPanelProps = {
  open: boolean;
  initialTab: "members" | "invites";
  isDesktop: boolean;
  room: RoomDetail;
  auto: RoomAuto;
  myUserId: string;
  myRole: Role;
  members: Member[];
  onClose: () => void;
  onRenameRoom: (name: string) => Promise<void>;
  onSetAuto: (enabled: boolean) => Promise<void>;
  onUpdateConcurrency?: (aiConcurrency: number) => Promise<void>;
  onChangeMemberRole: (userId: string, role: "editor" | "viewer") => Promise<void>;
  onRemoveMember: (userId: string) => Promise<void>;
  onLeaveRoom: () => Promise<void>;
};

export function RoomPanel({
  open,
  initialTab,
  isDesktop,
  room,
  auto,
  myUserId,
  myRole,
  members,
  onClose,
  onRenameRoom,
  onSetAuto,
  onUpdateConcurrency,
  onChangeMemberRole,
  onRemoveMember,
  onLeaveRoom,
}: RoomPanelProps) {
  const { handleUnauthenticated } = useApp();
  const [tab, setTab] = useState<"members" | "invites">(initialTab);
  const autoTitleId = useId();
  const autoDescId = useId();
  const [autoBusy, setAutoBusy] = useState(false);
  const [autoError, setAutoError] = useState<string | null>(null);

  // Room rename state
  const [renaming, setRenaming] = useState(false);
  const [nameInput, setNameInput] = useState(room.name);
  const [renameBusy, setRenameBusy] = useState(false);
  const [renameError, setRenameError] = useState<string | null>(null);

  // Member inline confirmations & errors
  const [confirmRemoveId, setConfirmRemoveId] = useState<string | null>(null);
  const [confirmLeave, setConfirmLeave] = useState(false);
  const [memberBusyId, setMemberBusyId] = useState<string | null>(null);
  const [memberError, setMemberError] = useState<string | null>(null);

  // Invites state
  const [invites, setInvites] = useState<Invite[]>([]);
  const [invitesLoading, setInvitesLoading] = useState(false);
  const [invitesError, setInvitesError] = useState<string | null>(null);
  const [inviteRole, setInviteRole] = useState<"editor" | "viewer">("editor");
  const [expiresIn, setExpiresIn] = useState<"1d" | "7d" | "30d">("7d");
  const [creatingInvite, setCreatingInvite] = useState(false);
  const [highlightInviteId, setHighlightInviteId] = useState<string | null>(null);
  const [copiedInviteId, setCopiedInviteId] = useState<string | null>(null);
  const [fallbackInviteId, setFallbackInviteId] = useState<string | null>(null);
  const [confirmRevokeId, setConfirmRevokeId] = useState<string | null>(null);
  const [revokingId, setRevokingId] = useState<string | null>(null);

  const copyTimerRef = useRef<number | null>(null);
  const highlightTimerRef = useRef<number | null>(null);

  useEffect(() => {
    setTab(myRole === "viewer" ? "members" : initialTab);
  }, [initialTab, myRole, open]);

  useEffect(() => {
    setNameInput(room.name);
    setRenaming(false);
    setRenameError(null);
    setAutoError(null);
  }, [room.id, room.name]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose, open]);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
      if (highlightTimerRef.current !== null) window.clearTimeout(highlightTimerRef.current);
    };
  }, []);

  const fetchInvites = useCallback(async () => {
    if (myRole === "viewer") return;
    setInvitesLoading(true);
    setInvitesError(null);
    try {
      const res = await api.getRoomInvites(room.id);
      setInvites(res.invites);
    } catch (err) {
      if (isApiError(err) && err.status === 401) {
        handleUnauthenticated(true);
        return;
      }
      setInvitesError(formatErrorMessage(err));
    } finally {
      setInvitesLoading(false);
    }
  }, [handleUnauthenticated, myRole, room.id]);

  useEffect(() => {
    if (open && tab === "invites" && myRole !== "viewer") {
      void fetchInvites();
    }
  }, [fetchInvites, myRole, open, tab]);

  const sortedMembers = useMemo(() => {
    const rank = (r: Role) => (r === "owner" ? 0 : r === "editor" ? 1 : 2);
    return members.slice().sort((a, b) => rank(a.role) - rank(b.role));
  }, [members]);

  if (!open) return null;

  async function handleToggleAuto() {
    if (autoBusy || myRole !== "owner" || auto.status === "unavailable") return;
    setAutoError(null);
    setAutoBusy(true);
    try {
      await onSetAuto(!auto.enabled);
    } catch (err) {
      setAutoError(formatErrorMessage(err));
    } finally {
      setAutoBusy(false);
    }
  }

  async function handleSaveRename(e: FormEvent) {
    e.preventDefault();
    setRenameError(null);
    const err = validateRoomName(nameInput);
    if (err) {
      setRenameError(err);
      return;
    }
    setRenameBusy(true);
    try {
      await onRenameRoom(nameInput.trim());
      setRenaming(false);
    } catch (apiErr) {
      setRenameError(formatErrorMessage(apiErr));
    } finally {
      setRenameBusy(false);
    }
  }

  async function handleToggleRole(member: Member) {
    const nextRole = member.role === "viewer" ? "editor" : "viewer";
    setMemberError(null);
    setMemberBusyId(member.id);
    try {
      await onChangeMemberRole(member.id, nextRole);
    } catch (err) {
      setMemberError(formatErrorMessage(err));
    } finally {
      setMemberBusyId(null);
    }
  }

  async function handleConfirmRemove(member: Member) {
    setMemberError(null);
    setMemberBusyId(member.id);
    try {
      await onRemoveMember(member.id);
      setConfirmRemoveId(null);
    } catch (err) {
      setMemberError(formatErrorMessage(err));
    } finally {
      setMemberBusyId(null);
    }
  }

  async function handleConfirmLeave() {
    setMemberError(null);
    setMemberBusyId(myUserId);
    try {
      await onLeaveRoom();
    } catch (err) {
      setMemberError(formatErrorMessage(err));
      setMemberBusyId(null);
    }
  }

  async function handleCreateInvite() {
    setInvitesError(null);
    setCreatingInvite(true);
    try {
      const { invite } = await api.createRoomInvite(room.id, { role: inviteRole, expiresIn });
      setInvites((prev) => [invite, ...prev]);
      setHighlightInviteId(invite.id);
      if (highlightTimerRef.current !== null) window.clearTimeout(highlightTimerRef.current);
      highlightTimerRef.current = window.setTimeout(() => {
        setHighlightInviteId(null);
      }, 2200);
    } catch (err) {
      if (isApiError(err) && err.status === 401) {
        handleUnauthenticated(true);
        return;
      }
      setInvitesError(formatErrorMessage(err));
    } finally {
      setCreatingInvite(false);
    }
  }

  async function handleCopyInvite(invite: Invite) {
    const fullUrl = `${window.location.origin}${invite.path}`;
    const ok = await copyToClipboard(fullUrl);
    if (ok) {
      setFallbackInviteId((cur) => (cur === invite.id ? null : cur));
      setCopiedInviteId(invite.id);
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => {
        setCopiedInviteId(null);
      }, 2000);
    } else {
      setFallbackInviteId(invite.id);
    }
  }

  async function handleConfirmRevoke(inviteId: string) {
    setInvitesError(null);
    setRevokingId(inviteId);
    try {
      await api.revokeRoomInvite(room.id, inviteId);
      setInvites((prev) => prev.filter((item) => item.id !== inviteId));
      setConfirmRevokeId(null);
    } catch (err) {
      if (isApiError(err) && err.status === 401) {
        handleUnauthenticated(true);
        return;
      }
      setInvitesError(formatErrorMessage(err));
    } finally {
      setRevokingId(null);
    }
  }

  const panelBody = (
    <div className="panel__content">
      <div className="panel__header">
        {!isDesktop ? <div className="sheet__handle" aria-hidden="true" /> : null}
        <div className="panel__top-row">
          <div className="panel__room-title-wrap">
            {renaming ? (
              <form className="panel__rename-form" onSubmit={handleSaveRename}>
                <label className="sr-only" htmlFor="rename-room-input">
                  房间名
                </label>
                <input
                  id="rename-room-input"
                  className="input"
                  type="text"
                  maxLength={40}
                  value={nameInput}
                  onChange={(e) => setNameInput(e.target.value)}
                  autoFocus
                />
                {renameError ? (
                  <p className="field-error" role="alert">
                    {renameError}
                  </p>
                ) : null}
                <div className="panel__rename-actions">
                  <button
                    type="button"
                    className="btn btn--secondary btn--compact"
                    disabled={renameBusy}
                    onClick={() => {
                      setRenaming(false);
                      setNameInput(room.name);
                      setRenameError(null);
                    }}
                  >
                    取消
                  </button>
                  <button
                    type="submit"
                    className="btn btn--primary btn--compact"
                    disabled={renameBusy || !nameInput.trim()}
                  >
                    {renameBusy ? "保存中…" : "保存"}
                  </button>
                </div>
              </form>
            ) : (
              <>
                <h2 className="panel__room-name">{room.name}</h2>
                {myRole === "owner" ? (
                  <button
                    type="button"
                    className="btn btn--ghost btn--compact"
                    onClick={() => {
                      setNameInput(room.name);
                      setRenaming(true);
                    }}
                  >
                    改名
                  </button>
                ) : null}
              </>
            )}
          </div>
          <button
            type="button"
            className="icon-btn"
            aria-label="关闭成员面板"
            onClick={onClose}
          >
            ×
          </button>
        </div>

        {myRole === "viewer" ? (
          <h3 className="panel__section-title">成员 {members.length}</h3>
        ) : (
          <div className="segmented segmented--compact" role="tablist" aria-label="房间管理">
            <button
              type="button"
              role="tab"
              aria-selected={tab === "members"}
              className={`segmented__btn${tab === "members" ? " is-active" : ""}`}
              onClick={() => setTab("members")}
            >
              成员 {members.length}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === "invites"}
              className={`segmented__btn${tab === "invites" ? " is-active" : ""}`}
              onClick={() => setTab("invites")}
            >
              邀请
            </button>
          </div>
        )}
      </div>

      <div className="panel__scroll">
        {tab === "members" || myRole === "viewer" ? (
          <div className="panel__section">
            <div className="room-auto-card">
              <div className="room-auto-card__head">
                <span id={autoTitleId} className="room-auto-card__title">
                  AI 自动总结
                </span>
                {myRole === "owner" ? (
                  <button
                    type="button"
                    role="switch"
                    className={`room-auto-switch${auto.enabled ? " is-on" : ""}`}
                    aria-checked={auto.enabled}
                    aria-labelledby={autoTitleId}
                    aria-describedby={autoDescId}
                    disabled={autoBusy || auto.status === "unavailable"}
                    onClick={() => void handleToggleAuto()}
                  >
                    <span className="room-auto-switch__track" aria-hidden="true">
                      <span className="room-auto-switch__thumb" />
                    </span>
                    <span>{auto.enabled ? "已打开" : "已关闭"}</span>
                  </button>
                ) : (
                  <span
                    className={`room-auto-state${auto.enabled ? " is-on" : ""}`}
                    aria-labelledby={autoTitleId}
                    aria-describedby={autoDescId}
                  >
                    {auto.enabled ? "已打开" : "已关闭"}
                  </span>
                )}
              </div>
              <p id={autoDescId} className="room-auto-card__desc">
                大家聊到的时间、地点、分工等，会被 AI 自动总结进方案；改动可以查看和撤回。
              </p>
              {auto.status === "unavailable" ? (
                <p className="room-auto-card__note" role="status">
                  管理员还没有配置默认模型，暂时无法自动总结。
                </p>
              ) : auto.status === "limit" ? (
                <p className="room-auto-card__note" role="status">
                  今天的 AI 总结次数用完了，明天恢复。
                </p>
              ) : null}
              {autoError ? (
                <p className="field-error" role="alert">
                  {autoError}
                </p>
              ) : null}
            </div>
            {onUpdateConcurrency ? (
              <RoomConcurrencySetting
                value={room.aiConcurrency ?? 3}
                max={room.aiConcurrencyMax ?? 8}
                canEdit={myRole === "owner"}
                onChange={onUpdateConcurrency}
              />
            ) : null}

            {memberError ? (
              <div className="alert alert--danger" role="alert">
                {memberError}
              </div>
            ) : null}

            <ul className="member-list" role="list">
              {sortedMembers.map((member) => {
                const isSelf = member.id === myUserId;
                const isBusy = memberBusyId === member.id;
                const isConfirmingRemove = confirmRemoveId === member.id;

                return (
                  <li key={member.id} className="member-item">
                    {isConfirmingRemove ? (
                      <div className="inline-confirm">
                        <p className="inline-confirm__text">
                          移除 {member.name}？对方会立刻看不到这个房间。
                        </p>
                        <div className="inline-confirm__actions">
                          <button
                            type="button"
                            className="btn btn--secondary btn--compact"
                            disabled={isBusy}
                            onClick={() => setConfirmRemoveId(null)}
                          >
                            取消
                          </button>
                          <button
                            type="button"
                            className="btn btn--danger btn--compact"
                            disabled={isBusy}
                            onClick={() => void handleConfirmRemove(member)}
                          >
                            {isBusy ? "移除中…" : "移除"}
                          </button>
                        </div>
                      </div>
                    ) : isSelf && confirmLeave ? (
                      <div className="inline-confirm">
                        <p className="inline-confirm__text">
                          离开这个房间？之后需要新的邀请才能回来。
                        </p>
                        <div className="inline-confirm__actions">
                          <button
                            type="button"
                            className="btn btn--secondary btn--compact"
                            disabled={isBusy}
                            onClick={() => setConfirmLeave(false)}
                          >
                            取消
                          </button>
                          <button
                            type="button"
                            className="btn btn--danger btn--compact"
                            disabled={isBusy}
                            onClick={() => void handleConfirmLeave()}
                          >
                            {isBusy ? "离开中…" : "离开"}
                          </button>
                        </div>
                      </div>
                    ) : (
                      <>
                        <div className="member-item__main">
                          <Avatar userId={member.id} name={member.name} />
                          <div className="member-item__info">
                            <div className="member-item__name-row">
                              <span className="member-item__name">{member.name}</span>
                              {isSelf ? <span className="badge badge--pine">我</span> : null}
                            </div>
                            <span className="member-item__role">
                              {formatRoleLabel(member.role)}
                            </span>
                          </div>
                        </div>

                        {myRole === "owner" && !isSelf && member.role !== "owner" ? (
                          <div className="member-item__actions">
                            <button
                              type="button"
                              className="btn btn--secondary btn--compact"
                              disabled={isBusy}
                              onClick={() => void handleToggleRole(member)}
                            >
                              {member.role === "viewer" ? "设为编辑" : "设为只读"}
                            </button>
                            <button
                              type="button"
                              className="btn btn--danger-outline btn--compact"
                              disabled={isBusy}
                              onClick={() => setConfirmRemoveId(member.id)}
                            >
                              移除
                            </button>
                          </div>
                        ) : null}

                        {isSelf && myRole !== "owner" ? (
                          <div className="member-item__actions">
                            <button
                              type="button"
                              className="btn btn--danger-outline btn--compact"
                              disabled={isBusy}
                              onClick={() => setConfirmLeave(true)}
                            >
                              离开房间
                            </button>
                          </div>
                        ) : null}
                      </>
                    )}
                  </li>
                );
              })}
            </ul>
          </div>
        ) : (
          <div className="panel__section">
            <div className="invite-gen">
              <div className="invite-gen__group">
                <span className="field__label">角色</span>
                <div className="segmented segmented--compact" role="group" aria-label="邀请角色">
                  <button
                    type="button"
                    className={`segmented__btn${inviteRole === "editor" ? " is-active" : ""}`}
                    aria-pressed={inviteRole === "editor"}
                    onClick={() => setInviteRole("editor")}
                  >
                    编辑
                  </button>
                  <button
                    type="button"
                    className={`segmented__btn${inviteRole === "viewer" ? " is-active" : ""}`}
                    aria-pressed={inviteRole === "viewer"}
                    onClick={() => setInviteRole("viewer")}
                  >
                    只读
                  </button>
                </div>
              </div>

              <div className="invite-gen__group">
                <span className="field__label">有效期</span>
                <div className="segmented segmented--compact" role="group" aria-label="邀请有效期">
                  {(
                    [
                      ["1d", "1 天"],
                      ["7d", "7 天"],
                      ["30d", "30 天"],
                    ] as const
                  ).map(([val, label]) => (
                    <button
                      key={val}
                      type="button"
                      className={`segmented__btn${expiresIn === val ? " is-active" : ""}`}
                      aria-pressed={expiresIn === val}
                      onClick={() => setExpiresIn(val)}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>

              <button
                type="button"
                className="btn btn--primary btn--full"
                disabled={creatingInvite}
                onClick={() => void handleCreateInvite()}
              >
                {creatingInvite ? "正在生成…" : "生成邀请链接"}
              </button>
            </div>

            {invitesError ? (
              <div className="alert alert--danger" role="alert">
                {invitesError}
              </div>
            ) : null}

            {invitesLoading ? (
              <p className="loading-line">加载中…</p>
            ) : invites.length === 0 ? (
              <p className="empty-invites">还没有生效中的邀请</p>
            ) : (
              <ul className="invite-list" role="list">
                {invites.map((inv) => {
                  const fullUrl = `${window.location.origin}${inv.path}`;
                  const isHighlighted = highlightInviteId === inv.id;
                  const isCopied = copiedInviteId === inv.id;
                  const isConfirmingRevoke = confirmRevokeId === inv.id;
                  const isRevoking = revokingId === inv.id;

                  return (
                    <li
                      key={inv.id}
                      className={`invite-card${isHighlighted ? " is-highlighted" : ""}`}
                    >
                      <div className="invite-card__meta">
                        <span>
                          {formatRoleLabel(inv.role)} · {formatInviteRemaining(inv.expiresAt)} · 已有{" "}
                          {inv.uses} 人加入
                        </span>
                        {myRole === "owner" ? (
                          <span className="invite-card__creator">{inv.createdBy.name} 生成</span>
                        ) : null}
                      </div>

                      <div className="invite-card__url" title={fullUrl}>
                        {fullUrl}
                      </div>

                      {isConfirmingRevoke ? (
                        <div className="inline-confirm">
                          <p className="inline-confirm__text">撤销后，这条链接立刻失效。</p>
                          <div className="inline-confirm__actions">
                            <button
                              type="button"
                              className="btn btn--secondary btn--compact"
                              disabled={isRevoking}
                              onClick={() => setConfirmRevokeId(null)}
                            >
                              取消
                            </button>
                            <button
                              type="button"
                              className="btn btn--danger btn--compact"
                              disabled={isRevoking}
                              onClick={() => void handleConfirmRevoke(inv.id)}
                            >
                              {isRevoking ? "撤销中…" : "撤销"}
                            </button>
                          </div>
                        </div>
                      ) : (
                        <div className="invite-card__actions">
                          <button
                            type="button"
                            className="btn btn--secondary btn--compact"
                            onClick={() => void handleCopyInvite(inv)}
                          >
                            {isCopied ? "已复制" : "复制"}
                          </button>
                          <button
                            type="button"
                            className="btn btn--danger-outline btn--compact"
                            onClick={() => setConfirmRevokeId(inv.id)}
                          >
                            撤销
                          </button>
                        </div>
                      )}

                      {fallbackInviteId === inv.id ? (
                        <CopyFallback
                          value={fullUrl}
                          onClose={() => setFallbackInviteId(null)}
                        />
                      ) : null}
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        )}
      </div>
    </div>
  );

  if (isDesktop) {
    return (
      <aside className="room-right-panel" aria-label="成员与邀请">
        {panelBody}
      </aside>
    );
  }

  return (
    <div className="sheet-backdrop" onClick={onClose}>
      <div
        className="sheet"
        role="dialog"
        aria-modal="true"
        aria-label="成员与邀请"
        onClick={(e) => e.stopPropagation()}
      >
        {panelBody}
      </div>
    </div>
  );
}
