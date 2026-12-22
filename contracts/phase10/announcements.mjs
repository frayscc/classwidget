// Domain logic shared by the isolated mock and the PostgreSQL transaction.
// Device projections are immutable within a revision, including across midnight.
const retained = (item, day) => !item.withdrawn && (!item.endDate || item.endDate >= day);
const contentKeys = ["title", "body", "startDate", "endDate", "priority"];

// 0.7.1/0.8.0 snapshots and operation results can still contain the retired flag.
export function publicAnnouncement({speak, ...item}) {
  return item;
}

export function announcementDisplay(board, includeChime = false) {
  return {
    announcementRevision: board.revision,
    items: board.items.filter(item => retained(item, board.publishedDate)).map(
      ({id, contentRevision, title, body, priority, pinned, startDate, endDate, updatedAt, chime}) =>
        ({id, contentRevision, title, body, priority, pinned, startDate, endDate, updatedAt, ...(includeChime && chime ? {chime:true} : {})})
    )
  };
}

export function announcementHandlers({
  classes, devices, roleFor, homeroomRole, id, utc, dayAt, isOnline, broadcast,
  audit, displayBump, rule, forbidden, missing, versionConflict
}) {
  function read({c, query = {}}) {
    const day = dayAt();
    let history = 0;
    const archive = c.announcements?.archive ?? [];
    const page = query.archivePage;
    const items = page ? archive.slice((page - 1) * 50, page * 50) : (c.announcements?.items ?? []).filter(item => retained(item, day) || ++history <= 200);
    const ids = new Set(items.map(item => item.id));
    return {
      announcementRevision: c.announcements?.revision ?? 0,
      displayRevision: c.revisions.displayRevision,
      items: items.map(publicAnnouncement),
      ...(page || archive.length ? {archiveTotal: archive.length} : {}),
      devices: [...devices.values()].filter(d => d.classId === c.classId && !d.revoked).map(d => ({
        deviceName: d.deviceName,
        online: isOnline(d),
        appliedRevision: d.noticeReceipt?.revision ?? null,
        appliedAt: d.noticeReceipt?.at ?? null,
        confirmations: (d.noticeConfirmations ?? []).filter(record => ids.has(record.id))
      }))
    };
  }

  function plan(c, session, command, day, at) {
    const role = roleFor(session, c);
    if (!role) forbidden();
    const {action, title, body, priority, pinned, startDate, endDate} = command;
    const {teacher} = session;
    const old = c.announcements;
    const items = old?.items ?? [];
    const existing = action === "create" ? undefined : items.find(item => item.id === command.id);
    const previous = existing && publicAnnouncement(existing);
    if (action !== "create" && !previous) missing();
    if (!homeroomRole(role)) {
      if (previous && (previous.authorId !== teacher.teacherId || previous.priority !== "normal")) forbidden();
      if (priority === "important" || action === "pin" ||
          (pinned !== undefined && pinned !== (previous?.pinned ?? false))) forbidden();
    }
    if (previous && (previous.revision !== command.revision ||
        previous.withdrawn !== (action === "archive"))) versionConflict(c);
    // Archive is teacher-only metadata. Do not alter the device snapshot or invalidate acknowledgments.
    if (action === "archive") {
      const item = {...previous, archived: true, revision: previous.revision + 1};
      return {c, item, board: {...old, items: items.filter(row => row.id !== item.id),
        archive: [item, ...(old.archive ?? [])]}};
    }
    let next;
    if (action === "withdraw") next = {...previous, withdrawn: true};
    else if (action === "pin") next = {...previous, pinned};
    else {
      if (!title.trim() || !body.trim() || !title.isWellFormed() || !body.isWellFormed()) rule("ANNOUNCEMENT_TEXT");
      if ((startDate < day && startDate !== previous?.startDate) ||
          (endDate && (endDate < day || endDate < startDate))) rule("ANNOUNCEMENT_DATES");
      const initial = previous ?? {
        id: id(), authorId: teacher.teacherId, authorName: teacher.name ?? teacher.username,
        createdAt: at, withdrawn: false
      };
      next = {...initial, chime: command.chime ?? initial.chime ?? false, title: title.trim(), body: body.trim(), priority, pinned, startDate, endDate};
    }
    const changed = !previous || contentKeys.some(key => previous[key] !== next[key]);
    // Toggling a chime is metadata, like pinning. Do not invalidate a receipt.
    if (!changed && Boolean(previous.chime) === Boolean(next.chime) && previous.pinned === next.pinned && previous.withdrawn === next.withdrawn) return;
    const revision = (old?.revision ?? 0) + 1;
    const item = {...next, updatedAt: at, announcementRevision: revision,
      revision: (previous?.revision ?? 0) + 1,
      contentRevision: (previous?.contentRevision ?? 0) + Number(changed)};
    let history = 0, live = 0;
    // Keep the bounded current view separate from the permanent append-only log.
    const ordered = [item, ...items.filter(row => row.id !== item.id)].filter(row => {
      if (retained(row, day)) { live++; return true; }
      return ++history <= 200;
    });
    if (live > 100) rule("ANNOUNCEMENT_LIMIT");
    return {c, item, board: {revision, ...(old?.archive ? {archive: old.archive} : {}), items: ordered, publishedDate: day,
      displayRevision: c.revisions.displayRevision + 1}};
  }

  function write(ctx) {
    const {c, session, body} = ctx;
    const targets = [c.classId, ...(body.additionalClassIds ?? [])];
    if (new Set(targets).size !== targets.length) rule("DUPLICATE_CLASS");
    const day = dayAt(), at = utc();
    // Prepare every class first, even for the in-memory implementation.
    const plans = targets.map(key => {
      const target = classes.get(key);
      if (!target) forbidden();
      return plan(target, session, body, day, at);
    });
    for (const change of plans) {
      if (!change) continue;
      const {c: target, item, board} = change;
      target.announcements = board;
      const versions = new Map(board.items.map(row => [row.id, row.contentRevision]));
      for (const d of devices.values()) if (d.classId === target.classId && d.noticeConfirmations) {
        d.noticeConfirmations = d.noticeConfirmations.filter(row => versions.get(row.id) === row.contentRevision);
      }
      audit({at, classId: target.classId, actor: session.teacherId, action: body.action, noticeEvent: item});
      if (body.action === "archive") broadcast(target, "class");
      else displayBump(target);
    }
    return read(ctx);
  }

  function confirm({c, binding, body}) {
    const {id, contentRevision} = body;
    const item = c.announcements?.items.find(row => row.id === id);
    if (!item) missing();
    if (item.contentRevision !== contentRevision || item.withdrawn) versionConflict(c);
    const day = dayAt();
    if (item.priority !== "important" || !retained(item, day) || item.startDate > day)
      rule("ANNOUNCEMENT_NOT_ACTIVE_IMPORTANT");
    const records = binding.noticeConfirmations ??= [];
    const previous = records.find(row => row.id === id && row.contentRevision === contentRevision);
    if (previous) return previous;
    const confirmedAt = utc();
    const receipt = {id, contentRevision, confirmedAt};
    records.push(receipt);
    audit({at: confirmedAt, classId: c.classId, actor: binding.bindingId, action: "confirm", noticeEvent: receipt});
    broadcast(c, "devices");
    return receipt;
  }

  return {getAnnouncements: read, writeAnnouncement: write, confirmAnnouncement: confirm};
}
