import { test } from '@japa/runner'
import testUtils from '@adonisjs/core/services/test_utils'
import type { Socket } from 'socket.io-client'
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
const name = () => `drafts-${Date.now().toString(36)}-${++room}`

type Draft = { channelId: number; user: { id: number; nickname: string }; text: string }
const draftsOf = (socket: Socket, channelId: number) =>
  socket.timeout(2000).emitWithAck('drafts:get', { channelId }) as Promise<Draft[]>

async function textOf(pending: Promise<Draft>) {
  const draft = await pending
  return draft.text
}

async function room2() {
  const alice = await makeUser()
  const bob = await makeUser()
  const channel = await channels.create(alice.id, { name: name(), type: 'public' })
  await channels.join(bob.id, channel.name)
  return { alice, bob, channel }
}

test.group('UC11: typing and live drafts', (group) => {
  group.setup(async () => {
    const rollback = await testUtils.db().migrate()
    await attachRealtime()
    return rollback
  })
  group.each.teardown(() => closeAll())

  test('every draft edit reaches other members, not outsiders or the author', async ({
    assert,
  }) => {
    const { alice, bob, channel } = await room2()
    const outsider = await makeUser()
    const [a1, a2, b, o] = [
      await connectAs(alice),
      await connectAs(alice),
      await connectAs(bob),
      await connectAs(outsider),
    ]

    const authorQuiet = silent(a2, 'draft')
    const outsiderQuiet = silent(o, 'draft')
    for (const text of ['h', 'he', 'hel']) {
      const edit = next<Draft>(b, 'draft')
      a1.emit('draft:set', { channelId: channel.id, text })
      const got = await edit
      assert.equal(got.text, text)
      assert.equal(got.user.id, alice.id)
      assert.equal(got.channelId, channel.id)
    }
    assert.isTrue(await authorQuiet)
    assert.isTrue(await outsiderQuiet)
  })

  test('opening a channel lists current drafts (members only)', async ({ assert }) => {
    const { alice, bob, channel } = await room2()
    const outsider = await makeUser()
    const a = await connectAs(alice)
    const b = await connectAs(bob)
    const seen = next(b, 'draft')
    a.emit('draft:set', { channelId: channel.id, text: 'half a thought' })
    await seen

    const late = await connectAs(bob) // e.g. another tab opened later
    const list = await draftsOf(late, channel.id)
    assert.deepEqual(
      list.map((d) => [d.user.id, d.text]),
      [[alice.id, 'half a thought']]
    )
    assert.deepEqual(await draftsOf(a, channel.id), []) // own draft not listed
    const o = await connectAs(outsider)
    assert.deepEqual(await draftsOf(o, channel.id), [])
    o.emit('draft:set', { channelId: channel.id, text: 'sneaky' })
    assert.lengthOf(await draftsOf(late, channel.id), 1)
  })

  test('sending, clearing and disconnecting end the draft', async ({ assert }) => {
    const { alice, bob, channel } = await room2()
    let a = await connectAs(alice)
    const b = await connectAs(bob)

    let edit = next<Draft>(b, 'draft')
    a.emit('draft:set', { channelId: channel.id, text: 'about to send' })
    await edit
    const cleared = next<Draft>(b, 'draft')
    await messages.send(channel.id, alice.id, 'about to send')
    assert.equal(await textOf(cleared), '')
    assert.deepEqual(await draftsOf(b, channel.id), [])

    edit = next<Draft>(b, 'draft')
    a.emit('draft:set', { channelId: channel.id, text: 'second' })
    await edit
    const erased = next<Draft>(b, 'draft')
    a.emit('draft:set', { channelId: channel.id, text: '   ' })
    assert.equal(await textOf(erased), '')

    edit = next<Draft>(b, 'draft')
    a.emit('draft:set', { channelId: channel.id, text: 'then the tab closes' })
    await edit
    const gone = next<Draft>(b, 'draft')
    a.disconnect()
    assert.equal(await textOf(gone), '')
    a = await connectAs(alice)
    assert.deepEqual(await draftsOf(b, channel.id), [])
  })

  test('closing the typing tab clears its draft even if another tab stays open', async ({
    assert,
  }) => {
    const { alice, bob, channel } = await room2()
    const a = await connectAs(alice)
    await connectAs(alice)
    const b = await connectAs(bob)
    const edited = next<Draft>(b, 'draft')
    a.emit('draft:set', { channelId: channel.id, text: 'only this tab is typing' })
    await edited
    const cleared = next<Draft>(b, 'draft')
    a.disconnect()
    assert.equal(await textOf(cleared), '')
    assert.deepEqual(await draftsOf(b, channel.id), [])
  })

  test('offline users neither see drafts nor leave drafts behind', async ({ client, assert }) => {
    const { alice, bob, channel } = await room2()
    const a = await connectAs(alice)
    const b = await connectAs(bob)

    await client.patch('/api/v1/account/status').loginAs(bob).json({ status: 'offline' })
    const quiet = silent(b, 'draft')
    a.emit('draft:set', { channelId: channel.id, text: 'bob is away' })
    assert.isTrue(await quiet)
    b.emit('draft:set', { channelId: channel.id, text: 'typing while offline' })
    assert.deepEqual(await draftsOf(a, channel.id), [])

    await client.patch('/api/v1/account/status').loginAs(bob).json({ status: 'online' })
    const edit = next<Draft>(a, 'draft')
    b.emit('draft:set', { channelId: channel.id, text: 'back' })
    await edit
    const cleared = next<Draft>(a, 'draft')
    await client.patch('/api/v1/account/status').loginAs(bob).json({ status: 'offline' })
    assert.equal(await textOf(cleared), '')
  })

  test('a removed memberâ€™s draft disappears and further edits are ignored', async ({
    assert,
  }) => {
    const admin = await makeUser()
    const guest = await makeUser()
    const channel = await channels.create(admin.id, { name: name(), type: 'private' })
    await channels.invite(channel.id, admin.id, guest.nickname)
    const a = await connectAs(admin)
    const g = await connectAs(guest)

    const edit = next<Draft>(a, 'draft')
    g.emit('draft:set', { channelId: channel.id, text: 'hello?' })
    await edit
    const cleared = next<Draft>(a, 'draft')
    await channels.revoke(channel.id, admin.id, guest.nickname)
    assert.equal(await textOf(cleared), '')

    const quiet = silent(a, 'draft')
    g.emit('draft:set', { channelId: channel.id, text: 'still here?' })
    assert.isTrue(await quiet)
  })
})
