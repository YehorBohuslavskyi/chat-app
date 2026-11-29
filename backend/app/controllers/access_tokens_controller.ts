import User from '#models/user'
import { loginValidator } from '#validators/user'
import type { HttpContext } from '@adonisjs/core/http'
import UserTransformer from '#transformers/user_transformer'
import realtime from '#services/realtime'

export default class AccessTokensController {
  async store({ request, serialize }: HttpContext) {
    const { email, password } = await request.validateUsing(loginValidator)

    const user = await User.verifyCredentials(email, password)
    const token = await User.accessTokens.create(user)

    return serialize({
      user: UserTransformer.transform(user),
      token: token.value!.release(),
    })
  }

  async destroy({ auth }: HttpContext) {
    const user = auth.getUserOrFail()
    if (user.currentAccessToken) {
      const tokenId = user.currentAccessToken.identifier
      await User.accessTokens.delete(user, tokenId)
      // Live connections opened with this token must close with it.
      await realtime.disconnectToken(String(tokenId))
    }

    return {
      message: 'Logged out successfully',
    }
  }
}
