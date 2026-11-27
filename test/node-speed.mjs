import assert from 'node:assert/strict'
import { sleep, waitFor } from './lib/cdp.mjs'
import { startHarness } from './lib/harness.mjs'

const harness = await startHarness({ groups: 3, nodes: 2, connections: 2, nodeSpeed: true })
const { mock } = harness
const group = 'Zashboard-Download-Test'
const resultsKey = 'cache/node-download-speed-results'

const installDownloadStream = (mockUrl) => {
  const realFetch = window.fetch.bind(window)
  const chunk = new Uint8Array(5_000_000)
  window.mockSpeedInterval = 200

  window.fetch = async (input, options) => {
    if (typeof input !== 'string' || !input.startsWith('https://speed.cloudflare.com/__down?')) {
      return realFetch(input, options)
    }

    const size = Number(new URL(input).searchParams.get('bytes'))
    const { signal } = options
    await realFetch(`${mockUrl}/__mock/speed-download?bytes=${size}`, { signal })

    let remaining = size
    const body = new ReadableStream({
      async pull(controller) {
        await new Promise((resolve) => setTimeout(resolve, window.mockSpeedInterval))
        if (signal.aborted) {
          controller.error(signal.reason)
          return
        }

        const bytes = Math.min(remaining, chunk.length)
        remaining -= bytes
        controller.enqueue(chunk.subarray(0, bytes))
        if (!remaining) controller.close()
      },
    })

    return new Response(body, { headers: { 'content-length': String(size) } })
  }
}

try {
  await harness.setMockControl({ speedRuleFirst: false })
  const page = await harness.openProxiesPage()
  await page.call('Page.addScriptToEvaluateOnNewDocument', {
    source: `(${installDownloadStream.toString()})(${JSON.stringify(mock.url)})`,
  })

  const until = async (expression, message) => {
    assert.notEqual(await waitFor(() => page.evaluate(expression)), null, message)
  }
  const click = (selector) =>
    page.evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`)
  const pickDropdownOption = async (trigger, choice) => {
    await page.clickSelector(trigger)
    const listboxId = await page.evaluate(
      `document.querySelector(${JSON.stringify(trigger)}).getAttribute('aria-controls')`,
    )
    const optionsSelector = JSON.stringify(`#${listboxId} [role="option"]`)
    const match =
      typeof choice === 'number'
        ? `options[${choice}]`
        : `options.find((option) => option.textContent.trim() === ${JSON.stringify(choice)})`
    const optionId = `(() => {
      const options = Array.from(document.querySelectorAll(${optionsSelector}))
      return (${match})?.id
    })()`
    await until(optionId, 'dropdown option is visible')
    await page.clickSelector(`#${await page.evaluate(optionId)}`)
  }
  const showSpeedPage = () => page.evaluate(`location.hash = '/speed-test'`)
  const readResults = () =>
    page.evaluateJson(`localStorage.getItem(${JSON.stringify(resultsKey)}) || '{}'`)
  const finished = `document.querySelector('[data-node-speed-progress]') && !document.querySelector('[data-node-speed-cancel]')`
  const singleTest = `[data-node-speed-row="${mock.nodeNames[1]}"] [data-node-speed-single]`

  await showSpeedPage()
  await until(
    `location.hash === '#/speed-test' && document.querySelector('.base-container')`,
    'inactive route',
  )
  assert.equal(
    await page.evaluate(`Boolean(document.querySelector('[data-nav-key="nodeSpeed"]'))`),
    false,
  )
  assert.equal(
    await page.evaluate(`Boolean(document.querySelector('[data-node-speed-single]'))`),
    false,
  )
  console.log('✓ 规则顺序错误时隐藏入口和测试控件')

  await harness.setMockControl({ speedRuleFirst: true })
  await page.reload()
  await until(`document.querySelectorAll('[data-node-speed-row]').length === 2`, 'configured page')
  assert.ok(await page.evaluate(`Boolean(document.querySelector('[data-nav-key="nodeSpeed"]'))`))
  await until(
    `(() => {
      const page = document.querySelector('[data-node-speed-page]')
      const viewportLeft = page.getBoundingClientRect().left
      const toolbar = page.querySelector('[data-node-speed-toolbar]').getBoundingClientRect()
      const row = page.querySelector('[data-node-speed-row]').getBoundingClientRect()
      return row.width < page.clientWidth - 100 &&
        Math.abs(row.left + row.right - 2 * viewportLeft - page.clientWidth) < 2 &&
        Math.abs(toolbar.left - row.left) < 2 &&
        Math.abs(toolbar.right - row.right) < 2
    })()`,
    'desktop controls and rows share a centered column',
  )
  console.log('✓ 桌面工具栏与节点列表居中并对齐')
  await click(singleTest)
  await until(finished, 'single test completed')
  const firstResults = await readResults()
  assert.equal(Object.keys(firstResults).length, 1)
  const firstResult = Object.values(firstResults)[0]
  assert.ok(firstResult.mbps > 500 && firstResult.mbps < 1000, JSON.stringify(firstResult))
  assert.deepEqual(mock.speedSelections, [mock.nodeNames[1], 'DIRECT'])
  assert.ok(mock.speedRequests.length > 4, 'download continues across segment boundaries')
  assert.ok(
    mock.speedRequests.reduce((total, request) => total + request.bytes, 0) <= 1_000_000_000,
  )
  assert.equal(mock.speedConnections.size, 0)
  console.log('✓ 单节点完成连续分段采样并恢复原选择')

  await pickDropdownOption('[data-node-speed-sort]', 1)
  await until(
    `document.querySelector('[data-node-speed-row]').dataset.nodeSpeedRow === ${JSON.stringify(mock.nodeNames[1])}`,
    'measured node sorted before untested node',
  )
  console.log('✓ 按下载速度排序时未测节点排在后面')

  await page.evaluate(`window.mockSpeedInterval = 1`)
  await click(singleTest)
  await until(finished, 'capped test completed')
  assert.deepEqual(await readResults(), firstResults)
  assert.equal(mock.proxies[group].now, 'DIRECT')
  mock.speedConnections.clear()
  console.log('✓ 提前用完流量预算时保留上次成功结果')

  await page.evaluate(`window.mockSpeedInterval = 200`)
  await harness.setMockControl({ wrongSpeedRoute: true })
  await click(singleTest)
  await until(finished, 'incorrect route rejected')
  assert.deepEqual(await readResults(), firstResults)
  assert.equal(mock.proxies[group].now, 'DIRECT')
  assert.equal(mock.speedConnections.size, 1, 'an unverified connection must not be closed')
  mock.speedConnections.clear()
  await harness.setMockControl({ wrongSpeedRoute: false })
  console.log('✓ 错误代理链不保存结果，也不关闭未确认连接')

  await pickDropdownOption('[data-node-speed-group]', mock.groupNames[0])
  await until(`Boolean(document.querySelector('[data-node-speed-batch]'))`, 'group selected')
  assert.equal(await page.evaluate(`document.querySelectorAll('[data-node-speed-row]').length`), 2)

  let from = mock.speedSelections.length
  await click('[data-node-speed-batch]')
  await until(finished, 'nested group completed')
  assert.deepEqual(mock.speedSelections.slice(from), [...mock.nodeNames, 'DIRECT'])
  assert.equal(Object.keys(await readResults()).length, 2)
  console.log('✓ 整组递归展开，重复节点只测一次')

  from = mock.speedSelections.length
  await click('[data-node-speed-batch]')
  assert.notEqual(await waitFor(() => mock.speedConnections.size > 0), null)
  await sleep(650)
  await click('[data-node-speed-cancel]')
  await until(finished, 'group cancelled')
  assert.deepEqual(mock.speedSelections.slice(from), [mock.nodeNames[0], 'DIRECT'])
  assert.equal(mock.speedConnections.size, 0)
  console.log('✓ 取消清理已验证连接并恢复测速组')

  const savedResults = await readResults()
  await page.reload()
  await until(
    `document.querySelectorAll('[data-node-speed-result]').length === 2`,
    'reloaded results',
  )
  assert.deepEqual(await readResults(), savedResults)
  await page.evaluate(`location.hash = '/proxies'`)
  await page.waitForCards(3)

  const openGroup = async (name) => {
    const selector = `[data-group-name="${name}"]`
    const header = `${selector} .collapse-motion-header`
    const badge = JSON.stringify(`${selector} [data-proxy-download-result="${mock.nodeNames[0]}"]`)
    await page.clickSelector(header)
    await until(`Boolean(document.querySelector(${badge}))`, 'result beside proxy node')
    const result = await page.evaluate(`document.querySelector(${badge}).textContent.trim()`)
    await page.clickSelector(header)
    await until(`!document.querySelector(${badge})`, 'group collapsed')
    return result
  }
  assert.equal(await openGroup(mock.groupNames[0]), await openGroup(mock.groupNames[1]))
  console.log('✓ 刷新后保留结果，同节点在不同策略组展示同一速度')

  await page.evaluate(`(() => {
    const backends = JSON.parse(localStorage.getItem('setup/api-list'))
    backends.push({ ...backends[0], uuid: 'second-backend', label: 'Second' })
    localStorage.setItem('setup/api-list', JSON.stringify(backends))
    localStorage.setItem('setup/active-uuid', 'second-backend')
  })()`)
  await page.reload()
  await showSpeedPage()
  await until(
    `document.querySelectorAll('[data-node-speed-row]').length === 2`,
    'second backend page',
  )
  assert.equal(
    await page.evaluate(`document.querySelectorAll('[data-node-speed-result]').length`),
    0,
  )
  assert.deepEqual(await readResults(), savedResults)
  console.log('✓ 测速结果按后端隔离')

  const mobile = await harness.openProxiesPage({
    viewport: { width: 390, height: 844, mobile: true },
  })
  const mobileTab = '.tab-bar [data-nav-key="nodeSpeed"]'
  assert.notEqual(
    await waitFor(() =>
      mobile.evaluate(
        `Boolean(document.querySelector(${JSON.stringify(mobileTab)})?.getBoundingClientRect().width)`,
      ),
    ),
    null,
    'mobile speed tab is visible after checking the backend configuration',
  )
  await mobile.clickSelector(mobileTab)
  assert.notEqual(
    await waitFor(() =>
      mobile.evaluate(`document.querySelectorAll('[data-node-speed-row]').length === 2`),
    ),
    null,
  )
  assert.equal(await mobile.evaluate('document.documentElement.scrollWidth <= innerWidth'), true)
  console.log('✓ 移动端导航可以打开测速页')
} finally {
  await harness.close()
}
