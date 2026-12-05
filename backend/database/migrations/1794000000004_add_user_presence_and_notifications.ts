import { BaseSchema } from '@adonisjs/lucid/schema'

export default class extends BaseSchema {
  async up() {
    this.schema.raw(
      `ALTER TABLE users ADD COLUMN status varchar(8) NOT NULL DEFAULT 'online'
       CHECK (status IN ('online', 'dnd', 'offline'))`
    )
    this.schema.raw(
      `ALTER TABLE users ADD COLUMN notification_mode varchar(8) NOT NULL DEFAULT 'all'
       CHECK (notification_mode IN ('all', 'mentions'))`
    )
  }

  async down() {
    this.schema.raw('ALTER TABLE users DROP COLUMN notification_mode')
    this.schema.raw('ALTER TABLE users DROP COLUMN status')
  }
}
