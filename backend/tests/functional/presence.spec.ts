import { test } from '@japa/runner'
import testUtils from '@adonisjs/core/services/test_utils'
import type { ApiClient } from '@japa/api-client'
import type User from '#models/user'
import ChannelService from '#services/channel_service'
import {
  attachRealtime,
  closeAll,
  connectAs,
  makeUser,
  next,
  silent,
} from '#tests/helpers/realtime'

const channels = new ChannelService()
let room = 0
const name = () => `presence-${Date.now().toString(36)}-${++room}`

type Member = { id: number; status: string }
const statusOf = (members: Member[], id: number) => members.find((m) => m.id === id)?.status
async function membersOf(client: ApiClient, url: string, user: User): Promise<Member[]> {
  const response = await client.get(url).loginAs(user)
  return (response.body() as { data: Member[] }).data
}

test.group('UC10: presence in member lists', (group) => {
  group.setup(async () => {
    const rollback = await testUtils.db().migrate()
    await attachRealtime()
    return rollback
  })
  group.each.teardown(() => closeAll())

  test('member list shows chosen status only while connected', async ({ client, assert }) => {
    const alice = await makeUser()
    const bob = await makeUser()
    const channel = await channels.create(alice.id, { name: name(), type: 'public' })
    await channels.join(bob.id, channel.name)
    const url = `/api/v1/channels/${channel.id}/members`

    let members = await membersOf(client, url, alice)
    assert.equal(statusOf(members, bob.id), 'offline') // no socket open

    const b = await connectAs(bob)
    members = await membersOf(client, url, alice)
    assert.equal(statusOf(members, bob.id), 'online')

    await client.patch('/api/v1/account/status').loginAs(bob).json({ status: 'dnd' })
    members = await membersOf(client, url, alice)
    assert.equal(statusOf(members, bob.id), 'dnd')

    await client.patch('/api/v1/account/status').loginAs(bob).json({ status: 'offline' })
    members = await membersOf(client, url, alice)
    assert.equal(statusOf(members, bob.id), 'offline')

    await client.patch('/api/v1/account/status').loginAs(bob).json({ status: 'online' })
    const closed = next(b, 'disconnect')
    b.disconnect()
    await closed.catch(() => {})
    await new Promise((resolve) => setTimeout(resolve, 100))
    members = await membersOf(client, url, alice)
    assert.equal(statusOf(members, bob.id), 'offline')
  })

  test('presence changes are pushed to people who share a channel', async ({ client, assert }) => {
    const alice = await makeUser()
    const bob = await makeUser()
    const outsider = await makeUser()
    const channel = await channels.create(alice.id, { name: name(), type: 'public' })
    await channels.join(bob.id, channel.name)
    const a = await connectAs(alice)
    const o = await connectAs(outsider)

    const online = next(a, 'presence')
    const outsiderQuiet = silent(o, 'presence', 500)
    const b = await connectAs(bob)
    assert.deepEqual(await online, { userId: bob.id, status: 'online' })
    assert.isTrue(await outsiderQuiet)

    const dnd = next(a, 'presence')
    await client.patch('/api/v1/account/status').loginAs(bob).json({ status: 'dnd' })
    assert.deepEqual(await dnd, { userId: bob.id, status: 'dnd' })

    const gone = next(a, 'presence')
    b.disconnect()
    assert.deepEqual(await gone, { userId: bob.id, status: 'offline' })
  })

  test('a second tab does not flicker presence; only the last one closing does', async ({
    assert,
  }) => {
    const alice = await makeUser()
    const bob = await makeUser()
    const channel = await channels.create(alice.id, { name: name(), type: 'public' })
    await channels.join(bob.id, channel.name)
    const a = await connectAs(alice)
    const firstTab = next(a, 'presence')
    const tab1 = await connectAs(bob)
    await firstTab

    const noFlicker = silent(a, 'presence', 400)
    const tab2 = await connectAs(bob)
    tab1.disconnect()
    assert.isTrue(await noFlicker)

    const gone = next(a, 'presence')
    tab2.disconnect()
    assert.deepEqual(await gone, { userId: bob.id, status: 'offline' })
  })
})
