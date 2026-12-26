CREATE TABLE IF NOT EXISTS external_connectors (instance TEXT PRIMARY KEY CHECK(instance IN ('cn','global')), origin TEXT, api_key TEXT, updated INTEGER NOT NULL);
