const assert = require('node:assert/strict');
const test = require('node:test');
const { Client } = require('pg');
const { createEvent, updateEvent, getAllEvents, getEventById, getManagedEventById } = require('../event-service');

test('PostgreSQL：分類寫入、公開篩選、草稿編輯及資料庫限制', async () => {
  const database = new Client();
  await database.connect();
  try {
    await database.query('BEGIN');
    const { rows: [manager] } = await database.query(
      "INSERT INTO users (email, role) VALUES ('ui01-ci@example.invalid', 'event_manager') RETURNING id, role"
    );
    const input = {
      title: 'UI01 category CI',
      description: '活動說明',
      organizer: '測試社團', location: 'Room 100%_A',
      category: 'lecture',
      registration_opens_at: '2029-12-01T00:00:00Z',
      registration_closes_at: '2029-12-31T00:00:00Z',
      starts_at: '2030-01-01T10:00:00Z',
      ends_at: '2030-01-01T12:00:00Z',
      is_published: true
    };
    const first = await createEvent(input, manager, database);
    assert.equal(first.organizer, input.organizer);
    assert.equal((await getEventById(first.id, database)).organizer, input.organizer);
    const renamed = '海洋社 & <資工系>';
    await updateEvent(first.id, { ...input, organizer: renamed }, manager, database);
    const { organizer, ...legacy } = input;
    await updateEvent(first.id, legacy, manager, database);
    assert.equal((await getEventById(first.id, database)).organizer, renamed);
    const second = await createEvent(input, manager, database);
    const otherCategory = await createEvent({ ...input, category: 'club' }, manager, database);
    const otherLocation = await createEvent({ ...input, location: 'Room 100XA' }, manager, database);
    const draft = await createEvent({ ...input, is_published: false }, manager, database);

    assert.deepEqual((await getAllEvents('100%_a', database, 'lecture')).map(event => event.id), [first.id, second.id]);
    assert.deepEqual((await getAllEvents('100%_a', database, 'club')).map(event => event.id), [otherCategory.id]);
    assert.equal((await getEventById(otherLocation.id, database)).category, 'lecture');
    assert.equal(await getEventById(draft.id, database), null);
    assert.equal((await getManagedEventById(draft.id, manager, database)).category, 'lecture');
    assert.equal((await updateEvent(draft.id, { ...input, category: 'sports' }, manager, database)).category, 'sports');
    assert.equal((await getEventById(draft.id, database)).is_published, true);

    await database.query('SAVEPOINT check_category');
    await assert.rejects(database.query('UPDATE events SET category = NULL WHERE id = $1', [first.id]), { code: '23502' });
    await database.query('ROLLBACK TO SAVEPOINT check_category');
    await assert.rejects(database.query("UPDATE events SET category = 'invalid' WHERE id = $1", [first.id]), { code: '23514' });
  } finally {
    await database.query('ROLLBACK');
    await database.end();
  }
});
