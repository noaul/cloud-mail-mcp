CREATE TABLE IF NOT EXISTS box_origins (id INTEGER PRIMARY KEY, source TEXT NOT NULL, display TEXT NOT NULL, default_manual INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS prefix_options (id INTEGER PRIMARY KEY CHECK(id=1), pattern TEXT NOT NULL, fixed TEXT NOT NULL, size INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS log_box_creation ON logs(accountId,created) WHERE tool='inbox_create' AND ok=1;
INSERT OR IGNORE INTO box_origins SELECT b.id,CASE WHEN min(l.client)='管理台' THEN 'admin' ELSE 'legacy:'||min(l.client) END,min(l.client),min(l.client)='管理台' AND b.label='' FROM boxes b JOIN logs l ON l.accountId=b.id AND l.tool='inbox_create' AND l.ok=1 AND l.created BETWEEN b.created AND b.created+300000 WHERE b.managed=1 GROUP BY b.id HAVING count(DISTINCT l.client)=1;
CREATE TABLE IF NOT EXISTS box_usage AS SELECT accountId,'legacy:'||client AS source,client AS display,max(created) AS lastUsed FROM logs WHERE ok=1 AND accountId IS NOT NULL AND client<>'管理台' GROUP BY accountId,client;
CREATE UNIQUE INDEX IF NOT EXISTS usage_by_client ON box_usage(accountId,source);
