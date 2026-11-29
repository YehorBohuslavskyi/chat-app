import { test } from '@japa/runner'
import testUtils from '@adonisjs/core/services/test_utils'
import ChannelService from '#services/channel_service'
import MessageService from '#services/message_service'
import {
  attachRealtime,
  closeAll,
  connectAs,
  makeUser,
  next,
  silent,
} from '#tests/helpers/realtime'

const channels = new ChannelService()
const messages = new MessageService()
let room = 0
const name = () => `status-${Date.now().toString(36)}-${++room}`

test.group('UC9: status and preferences', (group) => {
  group.setup(async () => {
    const rollback = await testUtils.db().migrate()
    await attachRealtime()
    return rollback
  })
  group.each.teardown(() => closeAll())

  test('new accounts are online with all notifications; both can be changed', async ({
    client,
    assert,
  }) => {
    const user = await makeUser('pref')
    const profile = await client.get('/api/v1/account/profile').loginAs(user)
    assert.equal(profile.body().data.status, 'online')
    assert.equal(profile.body().data.notificationMode, 'all')

    const dnd = await client.patch('/api/v1/account/status').loginAs(user).json({ status: 'dnd' })
    dnd.assertStatus(200)
    assert.equal(dnd.body().data.status, 'dnd')
    const mode = await client
      .patch('/api/v1/account/notifications')
      .loginAs(user)
      .json({ mode: 'mentions' })
    assert.equal(mode.body().data.notificationMode, 'mentions')

    const bad = await client
      .patch('/api/v1/account/status')
      .loginAs(user)
      .json({ status: 'away' } as never) // deliberately invalid
    bad.assertStatus(422)
    const badMode = await client
      .patch('/api/v1/account/notifications')
      .loginAs(user)
      .json({ mode: 'never' } as never) // deliberately invalid
    badMode.assertStatus(422)
    const anonymous = await client.patch('/api/v1/account/status').json({ status: 'dnd' })
    anonymous.assertStatus(401)
  })

  test('offline pauses live messages; going online resumes them and allows catch-up', async ({
    client,
    assert,
  }) => {
    const alice = await makeUser()
    const bob = await makeUser()
    const channel = await channels.create(alice.id, { name: name(), type: 'public' })
    await channels.join(bob.id, channel.name)
    const b = await connectAs(bob)
    const last = await messages.send(channel.id, alice.id, 'while online')

    await client.patch('/api/v1/account/status').loginAs(bob).json({ status: 'offline' })
    const quiet = silent(b, 'message')
    const missed = await messages.send(channel.id, alice.id, 'while bob is offline')
    assert.isTrue(await quiet)

    const ready = next(b, 'ready')
    await client.patch('/api/v1/account/status').loginAs(bob).json({ status: 'online' })
    await ready // server re-subscribed bob; client now catches up

    const catchUp = await client
      .get(`/api/v1/channels/${channel.id}/messages?after=${last.id}`)
      .loginAs(bob)
    assert.deepEqual(
      catchUp.body().data.items.map((item: { id: number }) => item.id),
      [missed.id]
    )
    const live = next(b, 'message')
    const after = await messages.send(channel.id, alice.id, 'bob is back')
    const got = await live
    assert.equal(got.id, after.id)
  })

  test('a user who connects while offline receives nothing live', async ({ client, assert }) => {
    const alice = await makeUser()
    const bob = await makeUser()
    const channel = await channels.create(alice.id, { name: name(), type: 'public' })
    await channels.join(bob.id, channel.name)
    await client.patch('/api/v1/account/status').loginAs(bob).json({ status: 'offline' })
    const b = await connectAs(bob)
    const quiet = silent(b, 'message')
    await messages.send(channel.id, alice.id, 'not live for offline bob')
    assert.isTrue(await quiet)
  })

  test('inviting an offline user does not resume messages or drafts', async ({
    client,
    assert,
  }) => {
    const alice = await makeUser()
    const bob = await makeUser()
    const channel = await channels.create(alice.id, { name: name(), type: 'private' })
    const a = await connectAs(alice)
    const b = await connectAs(bob)
    await client.patch('/api/v1/account/status').loginAs(bob).json({ status: 'offline' })
    const changed = next(b, 'channels:changed')
    await channels.invite(channel.id, alice.id, bob.nickname)
    await changed
    const quietMessage = silent(b, 'message')
    const quietDraft = silent(b, 'draft')
    await messages.send(channel.id, alice.id, 'wait for online')
    a.emit('draft:set', { channelId: channel.id, text: 'also private while offline' })
    assert.isTrue(await quietMessage)
    assert.isTrue(await quietDraft)
    assert.deepEqual(await b.timeout(2000).emitWithAck('drafts:get', { channelId: channel.id }), [])

    await client.patch('/api/v1/account/status').loginAs(bob).json({ status: 'online' })
    const live = next(b, 'message')
    const sent = await messages.send(channel.id, alice.id, 'now online')
    const received = await live
    assert.equal(received.id, sent.id)
  })

  test('status and notification changes reach every tab of the account', async ({
    client,
    assert,
  }) => {
    const user = await makeUser()
    const first = await connectAs(user)
    const second = await connectAs(user)
    const toFirst = next(first, 'account:changed')
    const toSecond = next(second, 'account:changed')
    await client.patch('/api/v1/account/status').loginAs(user).json({ status: 'dnd' })
    const firstStatus = await toFirst
    const secondStatus = await toSecond
    assert.equal(firstStatus.status, 'dnd')
    assert.equal(secondStatus.status, 'dnd')
    const preference = next(second, 'account:changed')
    await client.patch('/api/v1/account/notifications').loginAs(user).json({ mode: 'mentions' })
    const changedPreference = await preference
    assert.equal(changedPreference.notificationMode, 'mentions')
  })

  test('do not disturb still receives messages live (only notifications are muted)', async ({
    client,
    assert,
  }) => {
    const alice = await makeUser()
    const bob = await makeUser()
    const channel = await channels.create(alice.id, { name: name(), type: 'public' })
    await channels.join(bob.id, channel.name)
    const b = await connectAs(bob)
    await client.patch('/api/v1/account/status').loginAs(bob).json({ status: 'dnd' })
    const live = next(b, 'message')
    const sent = await messages.send(channel.id, alice.id, 'dnd still sees this')
    const got = await live
    assert.equal(got.id, sent.id)
  })
})
