const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const vm = require('node:vm')

function setup({ native = true } = {}) {
  const documentHandlers = {}

  function element(id) {
    const handlers = {}
    const classes = new Set()
    return {
      id,
      handlers,
      style: {},
      attributes: {},
      focused: false,
      classList: {
        add(name) { classes.add(name) },
        remove(name) { classes.delete(name) },
        contains(name) { return classes.has(name) }
      },
      addEventListener(name, handler) { handlers[name] = handler },
      setAttribute(name, value) { this.attributes[name] = value },
      getAttribute(name) { return this.attributes[name] },
      contains(target) { return target === this },
      focus() { this.focused = true }
    }
  }

  const elements = Object.fromEntries(
    ['floating-logo', 'contact-toggle', 'contact-popup'].map(id => [id, element(id)])
  )
  const toggle = elements['contact-toggle']
  const popup = elements['contact-popup']
  toggle.attributes['aria-expanded'] = 'false'

  const calls = { show: 0, hide: 0 }
  let popoverOpen = false
  if (native) {
    popup.matches = selector => selector === ':popover-open' && popoverOpen
    popup.showPopover = () => {
      if (popoverOpen) throw new Error('already open')
      calls.show++
      popoverOpen = true
      popup.handlers.toggle({ newState: 'open' })
    }
    popup.hidePopover = () => {
      if (!popoverOpen) throw new Error('not open')
      calls.hide++
      popoverOpen = false
      popup.handlers.toggle({ newState: 'closed' })
    }
  }

  const document = {
    activeElement: null,
    getElementById(id) { return elements[id] || null },
    addEventListener(name, handler) { documentHandlers[name] = handler }
  }

  vm.runInNewContext(fs.readFileSync('lib/js/contact.js', 'utf8'), {
    document,
    window: { matchMedia() { return { matches: true } } },
    HTMLElement: { prototype: native ? { popover: null } : {} }
  })
  documentHandlers.DOMContentLoaded()

  return { elements, documentHandlers, document, calls, isPopoverOpen: () => popoverOpen }
}

test('native popover opens on mouse hover and updates aria-expanded from toggle events', () => {
  const { elements, calls } = setup()
  const logo = elements['floating-logo']
  const toggle = elements['contact-toggle']
  const popup = elements['contact-popup']

  assert.equal(toggle.handlers.click, undefined)
  logo.handlers.pointerenter({ pointerType: 'touch' })
  assert.equal(calls.show, 0)

  logo.handlers.pointerenter({ pointerType: 'mouse' })
  assert.equal(calls.show, 1)
  assert.equal(popup.matches(':popover-open'), true)
  assert.equal(toggle.attributes['aria-expanded'], 'true')

  logo.handlers.pointerleave({ pointerType: 'mouse' })
  assert.equal(calls.hide, 1)
  assert.equal(popup.matches(':popover-open'), false)
  assert.equal(toggle.attributes['aria-expanded'], 'false')
})

test('native Escape closes the popover and restores focus to the toggle', () => {
  const { elements, documentHandlers, calls } = setup()
  const logo = elements['floating-logo']
  const toggle = elements['contact-toggle']

  logo.handlers.pointerenter({ pointerType: 'mouse' })
  documentHandlers.keydown({ key: 'Escape' })
  assert.equal(calls.hide, 1)
  assert.equal(toggle.attributes['aria-expanded'], 'false')
  assert.equal(toggle.focused, true)
})

test('native focus leaving the menu closes the popover but internal focus does not', () => {
  const { elements, calls } = setup()
  const logo = elements['floating-logo']
  const toggle = elements['contact-toggle']
  const popup = elements['contact-popup']

  logo.contains = target => target === logo || target === toggle || target === popup
  logo.handlers.pointerenter({ pointerType: 'mouse' })
  logo.handlers.focusout({ relatedTarget: popup })
  assert.equal(calls.hide, 0)

  logo.handlers.focusout({ relatedTarget: {} })
  assert.equal(calls.hide, 1)
})

test('fallback click toggle opens and closes the visible menu and updates aria-expanded', () => {
  const { elements } = setup({ native: false })
  const toggle = elements['contact-toggle']
  const popup = elements['contact-popup']

  assert.equal(typeof toggle.handlers.click, 'function')
  toggle.handlers.click()
  assert.equal(popup.classList.contains('visible'), true)
  assert.equal(toggle.attributes['aria-expanded'], 'true')

  toggle.handlers.click()
  assert.equal(popup.classList.contains('visible'), false)
  assert.equal(toggle.attributes['aria-expanded'], 'false')
})

test('fallback outside clicks close the menu while clicks inside leave it open', () => {
  const { elements, documentHandlers } = setup({ native: false })
  const logo = elements['floating-logo']
  const toggle = elements['contact-toggle']
  const popup = elements['contact-popup']

  logo.contains = target => target === logo || target === toggle || target === popup
  toggle.handlers.click()
  documentHandlers.click({ target: popup })
  assert.equal(popup.classList.contains('visible'), true)
  documentHandlers.click({ target: toggle })
  assert.equal(popup.classList.contains('visible'), true)
  documentHandlers.click({ target: {} })
  assert.equal(popup.classList.contains('visible'), false)
  assert.equal(toggle.attributes['aria-expanded'], 'false')
  assert.equal(toggle.focused, false)
})

test('fallback supports hover, Escape focus restore, and focusout closing', () => {
  const { elements, documentHandlers } = setup({ native: false })
  const logo = elements['floating-logo']
  const popup = elements['contact-popup']
  const toggle = elements['contact-toggle']

  logo.handlers.pointerenter({ pointerType: 'touch' })
  assert.equal(popup.classList.contains('visible'), false)

  logo.handlers.pointerenter({ pointerType: 'mouse' })
  assert.equal(popup.classList.contains('visible'), true)
  logo.handlers.pointerleave({ pointerType: 'mouse' })
  assert.equal(popup.classList.contains('visible'), false)

  logo.handlers.pointerenter({ pointerType: 'mouse' })
  documentHandlers.keydown({ key: 'Escape' })
  assert.equal(popup.classList.contains('visible'), false)
  assert.equal(toggle.focused, true)

  logo.handlers.pointerenter({ pointerType: 'mouse' })
  logo.handlers.focusout({ relatedTarget: {} })
  assert.equal(popup.classList.contains('visible'), false)
})

test('page exposes semantic landmarks, native popover markup, and safe contact links', () => {
  const html = fs.readFileSync('index.html', 'utf8')
  const css = fs.readFileSync('lib/css/gr.css', 'utf8')
  const js = fs.readFileSync('lib/js/contact.js', 'utf8')

  assert.match(html, /<main id="main-content">/)
  assert.match(html, /<h1 class="visually-hidden">/)
  assert.match(html, /<aside id="floating-logo" aria-label="Contact">/)
  assert.match(html, /id="contact-popup"[^>]*popover="auto"/)
  assert.doesNotMatch(html, /id="contact-popup"[^>]*\bhidden\b/)
  assert.match(html, /id="contact-toggle"[^>]*aria-controls="contact-popup"[^>]*aria-expanded="false"[^>]*popovertarget="contact-popup"/)
  assert.match(html, /<ul class="contact-list">/)
  assert.doesNotMatch(html, /user-scalable=no|maximum-scale=1/)
  assert.doesNotMatch(html, /lib\\/)

  const blankLinks = [...html.matchAll(/<a [^>]*target="_blank"[^>]*>/g)].map(match => match[0])
  assert.equal(blankLinks.length, 5)
  assert.ok(blankLinks.every(tag => /rel="noopener noreferrer"/.test(tag)))
  assert.ok(blankLinks.every(tag => /aria-label="[^"]+"/.test(tag)))

  const contactIcons = [...html.matchAll(/<img [^>]*class="contact-icon"[^>]*>/g)].map(match => match[0])
  assert.equal(contactIcons.length, 5)
  assert.ok(contactIcons.every(tag => /alt=""/.test(tag)))
  assert.equal((html.match(/<span class="tooltip" aria-hidden="true">/g) || []).length, 5)

  assert.doesNotMatch(html, /email-link|mailto:/)
  assert.doesNotMatch(js, /email-link|mailto:|getRandomItem/)

  assert.match(css, /@supports selector\(:popover-open\)/)
  assert.match(css, /@supports not selector\(:popover-open\)/)
  assert.match(css, /#contact-popup:popover-open/)
  assert.match(css, /@starting-style/)
  assert.match(css, /#contact-popup a:hover \.tooltip/)
  assert.match(css, /100dvh/)
  assert.doesNotMatch(css, /#music/)
})
