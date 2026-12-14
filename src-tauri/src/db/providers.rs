// Copied from ViboPLR src-tauri/src/db/providers.rs @ b0749ef0; trimmed for mobile.
// Only the information-type store; the image-provider half and the priority
// commands are not copied (mobile has no provider settings yet). Adds
// `info_retire_providers` (mobile: built-in providers that cannot answer here).
use super::*;

impl Database {

    // ── Information Types ────────────────────────────────────────

    /// Sync the information_types table from plugin manifests.
    /// Deactivates all types, then upserts incoming types as active.
    /// Types from missing plugins remain with active = 0.
    /// On conflict, preserves user-customized sort_order and priority.
    ///
    /// `core:` rows (the built-in local-lyrics provider, seeded by migration
    /// #13) are exempt from the deactivate pass: they come from no manifest,
    /// so this reconcile-against-installed-plugins would otherwise switch
    /// them off on every plugin reload. Same rule as `sync_image_providers`'
    /// core exemption. A user's own disable (`info_set_active`) still sticks —
    /// the upsert below only touches manifest rows.
    pub fn info_sync_types(&self, types: &[(String, String, String, String, String, i64, i64, i64, String)]) -> SqlResult<()> {
        let conn = self.conn.lock().unwrap();
        conn.execute_batch("BEGIN")?;
        conn.execute("UPDATE information_types SET active = 0 WHERE plugin_id NOT LIKE 'core:%'", [])?;
        let mut stmt = conn.prepare(
            "INSERT INTO information_types (type_id, name, entity, display_kind, plugin_id, ttl, sort_order, priority, active, description)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, 1, ?9)
             ON CONFLICT(type_id, plugin_id)
             DO UPDATE SET name = excluded.name,
                           entity = excluded.entity,
                           display_kind = excluded.display_kind,
                           ttl = excluded.ttl,
                           description = excluded.description,
                           active = 1"
        )?;
        for t in types {
            stmt.execute(rusqlite::params![t.0, t.1, t.2, t.3, t.4, t.5, t.6, t.7, t.8])?;
        }
        drop(stmt);
        conn.execute_batch("COMMIT")?;
        Ok(())
    }

    /// Get all active info types for an entity kind, grouped by type_id.
    /// Returns vec of (type_id, name, display_kind, ttl, sort_order, providers)
    /// where providers is a vec of (plugin_id, integer_id) ordered by priority.
    /// Metadata comes from the highest-priority (lowest priority value) provider.
    pub fn info_get_types_for_entity(&self, entity: &str) -> SqlResult<Vec<(String, String, String, i64, i64, Vec<(String, i64)>, String)>> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn.prepare(
            "SELECT id, type_id, name, display_kind, plugin_id, ttl, sort_order, priority, description
             FROM information_types
             WHERE entity = ?1 AND active = 1 AND enabled = 1
             ORDER BY sort_order, type_id, priority ASC"
        )?;
        let rows = stmt.query_map([entity], |row| {
            Ok((
                row.get::<_, i64>(0)?,    // id
                row.get::<_, String>(1)?,  // type_id
                row.get::<_, String>(2)?,  // name
                row.get::<_, String>(3)?,  // display_kind
                row.get::<_, String>(4)?,  // plugin_id
                row.get::<_, i64>(5)?,     // ttl
                row.get::<_, i64>(6)?,     // sort_order
                row.get::<_, i64>(7)?,     // priority
                row.get::<_, String>(8)?,  // description
            ))
        })?.collect::<SqlResult<Vec<_>>>()?;

        // Group by type_id: first row per type_id provides metadata, all rows contribute to provider chain
        let mut seen: std::collections::HashMap<String, usize> = std::collections::HashMap::new();
        let mut result: Vec<(String, String, String, i64, i64, Vec<(String, i64)>, String)> = Vec::new();

        for (id, type_id, name, display_kind, plugin_id, ttl, sort_order, _priority, description) in rows {
            if let Some(&idx) = seen.get(&type_id) {
                // Add provider to existing entry
                result[idx].5.push((plugin_id, id));
            } else {
                // New type_id — first (highest priority) provider sets metadata
                let idx = result.len();
                seen.insert(type_id.clone(), idx);
                result.push((type_id, name, display_kind, ttl, sort_order, vec![(plugin_id, id)], description));
            }
        }

        Ok(result)
    }

    /// Get a single cached info value by integer type ID.
    /// Returns (value, status, fetched_at) or None. Test-only: the app reads
    /// values per entity (`info_get_values_for_entity`).
    #[cfg(test)]
    pub fn info_get_value(&self, information_type_id: i64, entity_key: &str) -> SqlResult<Option<(String, String, i64)>> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn.prepare(
            "SELECT value, status, fetched_at FROM information_values
             WHERE information_type_id = ?1 AND entity_key = ?2"
        )?;
        let result = stmt.query_row(rusqlite::params![information_type_id, entity_key], |row| {
            Ok((row.get(0)?, row.get(1)?, row.get(2)?))
        });
        match result {
            Ok(r) => Ok(Some(r)),
            Err(rusqlite::Error::QueryReturnedNoRows) => Ok(None),
            Err(e) => Err(e),
        }
    }

    /// Get all cached info values for an entity key.
    /// Returns vec of (integer_id, type_id, value, status, fetched_at).
    pub fn info_get_values_for_entity(&self, entity_key: &str) -> SqlResult<Vec<(i64, String, String, String, i64)>> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn.prepare(
            "SELECT iv.information_type_id, it.type_id, iv.value, iv.status, iv.fetched_at
             FROM information_values iv
             JOIN information_types it ON it.id = iv.information_type_id
             WHERE iv.entity_key = ?1"
        )?;
        let rows = stmt.query_map([entity_key], |row| {
            Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?, row.get(4)?))
        })?.collect::<SqlResult<Vec<_>>>()?;
        Ok(rows)
    }

    /// Upsert an info value (insert or update) using integer type ID.
    pub fn info_upsert_value(&self, information_type_id: i64, entity_key: &str, value: &str, status: &str) -> SqlResult<()> {
        let conn = self.conn.lock().unwrap();
        conn.execute(
            "INSERT INTO information_values (information_type_id, entity_key, value, status, fetched_at)
             VALUES (?1, ?2, ?3, ?4, strftime('%s', 'now'))
             ON CONFLICT(information_type_id, entity_key)
             DO UPDATE SET value = excluded.value, status = excluded.status, fetched_at = excluded.fetched_at",
            rusqlite::params![information_type_id, entity_key, value, status],
        )?;
        Ok(())
    }

    /// Delete a cached info value by integer type ID.
    pub fn info_delete_value(&self, information_type_id: i64, entity_key: &str) -> SqlResult<()> {
        let conn = self.conn.lock().unwrap();
        conn.execute(
            "DELETE FROM information_values WHERE information_type_id = ?1 AND entity_key = ?2",
            rusqlite::params![information_type_id, entity_key],
        )?;
        Ok(())
    }

    /// Drop every cached value of one info type for an entity, from every
    /// provider row — switched off or inactive ones included, which the
    /// per-provider delete (driven by the *active* provider list) can't
    /// reach. Edit Properties' Clear lyrics. Returns how many rows went.
    pub fn info_delete_type_values(&self, type_id: &str, entity_key: &str) -> SqlResult<usize> {
        let conn = self.conn.lock().unwrap();
        conn.execute(
            "DELETE FROM information_values WHERE entity_key = ?2
             AND information_type_id IN (SELECT id FROM information_types WHERE type_id = ?1)",
            rusqlite::params![type_id, entity_key],
        )
    }


    /// Switch off built-in (`core:`) providers mobile can't answer, so the
    /// chain never asks them. Mobile has no local files (`core:local-lyrics`)
    /// and no Jellyfin video pages yet (`core:jellyfin`); the migration seeds
    /// their rows for the shared schema, and `info_sync_types` leaves `core:`
    /// rows alone, so this runs at every start. Their cached values stay.
    pub fn info_retire_providers(&self, plugin_ids: &[&str]) -> SqlResult<()> {
        let conn = self.conn.lock().unwrap();
        for id in plugin_ids {
            conn.execute("UPDATE information_types SET active = 0 WHERE plugin_id = ?1", [id])?;
        }
        Ok(())
    }
}
