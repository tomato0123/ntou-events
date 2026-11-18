const { Pool } = require('pg');
const { mockUsers } = require('./registration-service');

const pool = new Pool({
  connectionTimeoutMillis: 5000
});

// US-06／UI-07：系統管理員只能在一般使用者與活動管理者之間切換角色。
const ASSIGNABLE_ROLES = new Set(['user', 'event_manager']);
const SEARCH_LIMIT = 50;
const SEARCH_MAX_LENGTH = 100;
const LOG_LIMIT = 20;
const MAX_INTEGER = 2147483647;

// 記憶體權限異動紀錄（USE_MOCK_DB=true 時使用；正式資料存於 role_change_logs）
const mockRoleChangeLogs = [];
let mockLogId = 1;

function httpError(statusCode, message) {
  const error = new Error(message);
  error.statusCode = statusCode;
  return error;
}

function positiveInteger(value, label) {
  const text = String(value ?? '');
  const parsed = /^\d+$/.test(text) ? Number(text) : NaN;
  if (!Number.isInteger(parsed) || parsed <= 0 || parsed > MAX_INTEGER) {
    throw httpError(400, `${label}必須是正整數`);
  }
  return parsed;
}

function assignableRole(value) {
  if (!ASSIGNABLE_ROLES.has(value)) {
    throw httpError(400, '角色只能是 user 或 event_manager');
  }
  return value;
}

function operatorId(value) {
  if (!Number.isInteger(value) || value <= 0 || value > MAX_INTEGER) {
    throw httpError(401, '未登入或憑證無效');
  }
  return value;
}

function isMock(database) {
  return database.isMock === true ||
    (database === pool && process.env.USE_MOCK_DB === 'true');
}

// 只回傳權限管理需要的欄位，不包含 password_hash 等資料。
function publicUser(user) {
  return {
    id: user.id,
    name: user.name ?? null,
    email: user.email ?? null,
    role: user.role,
    campus_identity: user.campus_identity ?? null
  };
}

/**
 * 授予或撤銷活動管理者權限（US-06、BFR-05、NFR-08）
 * 角色變更與權限異動紀錄在同一條 SQL 陳述式內完成，兩者同時成功或同時失敗。
 * 系統管理員帳號不可透過此功能變更；角色未改變時不新增紀錄。
 */
async function setEventManagerPermission(userId, role, database = pool, operator = undefined) {
  const safeUserId = positiveInteger(userId, '使用者編號');
  const safeRole = assignableRole(role);
  const safeOperator = operatorId(operator);

  if (isMock(database)) {
    const target = mockUsers.find(user => user.id === safeUserId);
    if (!target || target.role === 'admin') {
      throw httpError(404, '找不到可變更權限的使用者');
    }
    const previousRole = target.role;
    target.role = safeRole;
    if (previousRole !== safeRole) {
      mockRoleChangeLogs.push({
        id: mockLogId++,
        operator_id: safeOperator,
        target_user_id: safeUserId,
        old_role: previousRole,
        new_role: safeRole,
        changed_at: new Date().toISOString()
      });
    }
    return { ...publicUser(target), previous_role: previousRole };
  }

  const result = await database.query(
    `WITH target AS (
       SELECT id, role AS old_role
       FROM users
       WHERE id = $1
         AND role <> 'admin'
       FOR UPDATE
     ),
     updated AS (
       UPDATE users
       SET role = $2
       FROM target
       WHERE users.id = target.id
       RETURNING users.id, users.name, users.email, users.role,
                 users.campus_identity, target.old_role
     ),
     logged AS (
       INSERT INTO role_change_logs (operator_id, target_user_id, old_role, new_role)
       SELECT $3, id, old_role, role
       FROM updated
       WHERE old_role <> role
       RETURNING id
     )
     SELECT id, name, email, role, campus_identity, old_role AS previous_role
     FROM updated`,
    [safeUserId, safeRole, safeOperator]
  );

  if (result.rowCount === 0) {
    throw httpError(404, '找不到可變更權限的使用者');
  }

  return result.rows[0];
}

/**
 * 使用者帳號查詢（BFR-05、UI-07）：依姓名或 Email 部分比對，最多回傳 50 筆。
 * 空白關鍵字回傳依編號排序的前 50 筆。
 */
async function searchUsers(search, database = pool) {
  const keyword = typeof search === 'string' ? search.trim() : '';
  if (keyword.length > SEARCH_MAX_LENGTH) {
    throw httpError(400, `搜尋關鍵字不可超過 ${SEARCH_MAX_LENGTH} 字`);
  }

  let rows;
  if (isMock(database)) {
    const needle = keyword.toLowerCase();
    rows = mockUsers
      .filter(user => !needle ||
        String(user.name ?? '').toLowerCase().includes(needle) ||
        String(user.email ?? '').toLowerCase().includes(needle))
      .sort((a, b) => a.id - b.id)
      .slice(0, SEARCH_LIMIT + 1);
  } else {
    // 跳脫 LIKE 萬用字元，避免使用者輸入 % 或 _ 時變成任意比對
    const pattern = `%${keyword.replace(/[\\%_]/g, char => `\\${char}`)}%`;
    rows = (await database.query(
      `SELECT id, name, email, role, campus_identity
       FROM users
       WHERE $1 = ''
          OR name ILIKE $2 ESCAPE '\\'
          OR email ILIKE $2 ESCAPE '\\'
       ORDER BY id ASC
       LIMIT ${SEARCH_LIMIT + 1}`,
      [keyword, pattern]
    )).rows;
  }

  return {
    data: rows.slice(0, SEARCH_LIMIT).map(publicUser),
    has_more: rows.length > SEARCH_LIMIT
  };
}

/**
 * 最近的權限異動紀錄（NFR-08：操作者、變更對象、變更結果及時間），僅供系統管理員查閱。
 */
async function listRoleChanges(database = pool) {
  let rows;
  if (isMock(database)) {
    const find = id => mockUsers.find(user => user.id === id) || {};
    rows = [...mockRoleChangeLogs]
      .sort((a, b) => b.changed_at.localeCompare(a.changed_at) || b.id - a.id)
      .slice(0, LOG_LIMIT)
      .map(log => ({
        ...log,
        operator_name: find(log.operator_id).name, operator_email: find(log.operator_id).email,
        target_name: find(log.target_user_id).name, target_email: find(log.target_user_id).email
      }));
  } else {
    rows = (await database.query(
      `SELECT l.id, l.old_role, l.new_role, l.changed_at,
              l.operator_id, op.name AS operator_name, op.email AS operator_email,
              l.target_user_id, t.name AS target_name, t.email AS target_email
       FROM role_change_logs AS l
       JOIN users AS op ON op.id = l.operator_id
       JOIN users AS t ON t.id = l.target_user_id
       ORDER BY l.changed_at DESC, l.id DESC
       LIMIT ${LOG_LIMIT}`
    )).rows;
  }

  return {
    data: rows.map(row => ({
      id: row.id,
      old_role: row.old_role,
      new_role: row.new_role,
      changed_at: new Date(row.changed_at).toISOString(),
      operator: { id: row.operator_id, name: row.operator_name ?? null, email: row.operator_email ?? null },
      target: { id: row.target_user_id, name: row.target_name ?? null, email: row.target_email ?? null }
    }))
  };
}

module.exports = {
  setEventManagerPermission,
  searchUsers,
  listRoleChanges,
  mockRoleChangeLogs
};
