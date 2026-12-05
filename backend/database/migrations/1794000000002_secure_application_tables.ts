import { BaseSchema } from '@adonisjs/lucid/schema'

export default class extends BaseSchema {
  async up() {
    if (this.db.dialect.name !== 'postgres') return
    // https://supabase.com/docs/guides/database/secure-data
    const { rows: roles } = await this.db.rawQuery(
      "SELECT rolname FROM pg_roles WHERE rolname IN ('anon', 'authenticated')"
    )
    for (const table of [
      'users',
      'auth_access_tokens',
      'channels',
      'channel_members',
      'channel_bans',
      'kick_votes',
    ]) {
      this.schema.raw(`ALTER TABLE ${table} ENABLE ROW LEVEL SECURITY`)
      for (const { rolname } of roles) {
        this.schema.raw(`REVOKE ALL ON TABLE ${table} FROM ${rolname}`)
      }
    }
  }

  async down() {}
}
