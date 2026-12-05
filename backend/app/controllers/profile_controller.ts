import UserTransformer from '#transformers/user_transformer'
import type { HttpContext } from '@adonisjs/core/http'
import realtime from '#services/realtime'
import { notificationModeValidator, statusValidator } from '#validators/user'

export default class ProfileController {
  async show({ auth, serialize }: HttpContext) {
    return serialize(UserTransformer.transform(auth.getUserOrFail()))
  }

  async updateStatus({ auth, request, serialize }: HttpContext) {
    const { status } = await request.validateUsing(statusValidator)
    const user = auth.getUserOrFail()
    const previous = user.status
    user.status = status
    await user.save()
    await realtime.statusChanged(user.id, previous, status)
    return serialize(UserTransformer.transform(user))
  }

  async updateNotifications({ auth, request, serialize }: HttpContext) {
    const { mode } = await request.validateUsing(notificationModeValidator)
    const user = auth.getUserOrFail()
    user.notificationMode = mode
    await user.save()
    await realtime.publishAccount(user.id)
    return serialize(UserTransformer.transform(user))
  }
}
