// Isolated fixtures; never connects to PostgreSQL or sends mail.
process.env.USE_MOCK_DB = 'true';
process.env.JWT_SECRET ||= 'us13-local-preview-only-secret-at-least-32-characters';
const { mockEvents } = require('../event-service');
for (const [id, title, location, category] of [
  [901, '海洋永續講座', '國立臺灣海洋大學行政大樓', 'lecture'],
  [902, '校園交流活動', '國立臺灣海洋大學行政大樓', 'club'],
  [903, '羽球交流', '國立臺灣海洋大學體育館', 'sports'],
  [904, '無法定位的活動', '', 'other']
]) mockEvents.push({ id, title, location, category, description: 'US-13 獨立預覽資料',
  starts_at: '2030-01-01T06:00:00Z', ends_at: '2030-01-01T08:00:00Z',
  registration_opens_at: '2026-01-01T00:00:00Z', registration_closes_at: '2029-12-31T00:00:00Z',
  is_published: true });
require('../index').listen(8133, '127.0.0.1', () => console.log('US-13 preview: http://127.0.0.1:8133'));
