import { UserSchema } from '#database/schema'
import hash from '@adonisjs/core/services/hash'
import { compose } from '@adonisjs/core/helpers'
import { withAuthFinder } from '@adonisjs/auth/mixins/lucid'
import { type AccessToken, DbAccessTokensProvider } from '@adonisjs/auth/access_tokens'
import { column } from '@adonisjs/lucid/orm'

export const userStatuses = ['online', 'dnd', 'offline'] as const
export type UserStatus = (typeof userStatuses)[number]
export const notificationModes = ['all', 'mentions'] as const
export type NotificationMode = (typeof notificationModes)[number]

export default class User extends compose(UserSchema, withAuthFinder(hash)) {
  @column()
  declare firstName: string
  @column()
  declare lastName: string
  @column()
  declare nickname: string
  @column()
  declare status: UserStatus
  @column()
  declare notificationMode: NotificationMode
  static accessTokens = DbAccessTokensProvider.forModel(User)
  declare currentAccessToken?: AccessToken

  get initials() {
    const [first, last] = this.fullName ? this.fullName.split(' ') : this.email.split('@')
    if (first && last) {
      return `${first.charAt(0)}${last.charAt(0)}`.toUpperCase()
    }
    return `${first.slice(0, 2)}`.toUpperCase()
  }
}
