import { test } from '@japa/runner'
import testUtils from '@adonisjs/core/services/test_utils'
import { io as connect } from 'socket.io-client'
import ChannelService from '#services/channel_service'
import MessageService from '#services/message_service'
import {
  attachRealtime,
  closeAll,
  connectAs,
  makeUser,
  next,
  silent,
  tokenFor,
  url,
} from '#tests/helpers/realtime'

const channels = new ChannelService()
const messages = new MessageService()
let room = 0
const name = () => `live-${Date.now().toString(36)}-${++room}`

test.group('Realtime: transport and delivery', (group) => {
  group.setup(async () => {
    const rollback = await testUtils.db().migrate()
    await attachRealtime()
    return rollback
  })
  group.each.teardown(() => closeAll())

  test('connections without a valid token are refused', async ({ assert }) => {
    for (const auth of [{}, { token: 'oat_not-a-real-token' }]) {
      const socket = connect(url(), {
        auth,
        transports: ['websocket'],
        forceNew: true,
        reconnection: false,
      })
      const error = await next<Error>(socket, 'connect_error')
      assert.equal(error.message, 'E_UNAUTHORIZED')
      socket.disconnect()
    }
  })

  test('members receive committed messages live; outsiders do not', async ({ assert }) => {
    const alice = await makeUser()
    const bob = await makeUser()
    const outsider = await makeUser()
    const channel = await channels.create(alice.id, { name: name(), type: 'public' })
    await channels.join(bob.id, channel.name)
    const [a, b, o] = [await connectAs(alice), await connectAs(bob), await connectAs(outsider)]

    const toBob = next(b, 'message')
    const toAlice = next(a, 'message')
    const toOutsider = silent(o, 'message')
    const sent = await messages.send(channel.id, alice.id, `hi @${bob.nickname}`)

    const bobGot = await toBob
    const aliceGot = await toAlice
    assert.equal(bobGot.id, sent.id)
    assert.deepEqual(bobGot.mentions, [bob.id])
    assert.equal(aliceGot.id, sent.id) // sender's other tabs stay in sync
    assert.isTrue(await toOutsider)
  })

  test('a new member starts receiving without reconnecting', async ({ assert }) => {
    const alice = await makeUser()
    const bob = await makeUser()
    const channel = await channels.create(alice.id, { name: name(), type: 'private' })
    const b = await connectAs(bob)

    const changed = next(b, 'channels:changed')
    await channels.invite(channel.id, alice.id, bob.nickname)
    await changed

    const received = next(b, 'message')
    const sent = await messages.send(channel.id, alice.id, 'welcome')
    const got = await received
    assert.equal(got.id, sent.id)
  })

  test('revoked, banned and leaving members lose live access immediately', async ({ assert }) => {
    const admin = await makeUser()
    const revoked = await makeUser()
    const priv = await channels.create(admin.id, { name: name(), type: 'private' })
    await channels.invite(priv.id, admin.id, revoked.nickname)
    const r = await connectAs(revoked)

    const removed = next(r, 'channel:removed')
    await channels.revoke(priv.id, admin.id, revoked.nickname)
    assert.deepEqual(await removed, { channelId: priv.id })
    const quiet = silent(r, 'message')
    await messages.send(priv.id, admin.id, 'not for you')
    assert.isTrue(await quiet)

    const banned = await makeUser()
    const leaver = await makeUser()
    const pub = await channels.create(admin.id, { name: name(), type: 'public' })
    await channels.join(banned.id, pub.name)
    await channels.join(leaver.id, pub.name)
    const [bs, ls] = [await connectAs(banned), await connectAs(leaver)]
    const banRemoved = next(bs, 'channel:removed')
    await channels.kick(pub.id, admin.id, banned.nickname)
    await banRemoved
    const leaveRemoved = next(ls, 'channel:removed')
    await channels.leave(pub.id, leaver.id)
    await leaveRemoved

    const quietBanned = silent(bs, 'message')
    const quietLeaver = silent(ls, 'message')
    await messages.send(pub.id, admin.id, 'after removal')
    assert.isTrue(await quietBanned)
    assert.isTrue(await quietLeaver)
  })

  test('remaining members are told the member list changed', async () => {
    const admin = await makeUser()
    const member = await makeUser()
    const channel = await channels.create(admin.id, { name: name(), type: 'public' })
    const a = await connectAs(admin)
    const joined = next(a, 'members:changed')
    await channels.join(member.id, channel.name)
    await joined
  })

  test('deleting a channel removes it for every member', async ({ assert }) => {
    const admin = await makeUser()
    const member = await makeUser()
    const channel = await channels.create(admin.id, { name: name(), type: 'public' })
    await channels.join(member.id, channel.name)
    const [a, m] = [await connectAs(admin), await connectAs(member)]
    const toAdmin = next(a, 'channel:removed')
    const toMember = next(m, 'channel:removed')
    await channels.leave(channel.id, admin.id)
    assert.deepEqual(await toAdmin, { channelId: channel.id })
    assert.deepEqual(await toMember, { channelId: channel.id })
  })

  test('logout closes sockets opened with that token', async ({ client }) => {
    const user = await makeUser()
    const token = await tokenFor(user)
    const socket = await connectAs(user, token)
    const closed = next(socket, 'disconnect')
    const response = await client.post('/api/v1/account/logout').bearerToken(token)
    response.assertStatus(200)
    await closed
  })
})
