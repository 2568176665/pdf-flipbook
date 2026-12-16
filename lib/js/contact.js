document.addEventListener('DOMContentLoaded', function () {
  const floatingLogo = document.getElementById('floating-logo')
  const contactToggle = document.getElementById('contact-toggle')
  const contactPopup = document.getElementById('contact-popup')

  if (!floatingLogo || !contactToggle || !contactPopup) return

  const supportsPopover = typeof HTMLElement !== 'undefined' &&
    Object.hasOwn(HTMLElement.prototype, 'popover')

  const isOpen = () => supportsPopover
    ? contactPopup.matches(':popover-open')
    : contactPopup.classList.contains('visible')

  const setExpanded = (open) => {
    contactToggle.setAttribute('aria-expanded', String(open))
  }

  const openContactPopup = () => {
    if (isOpen()) return
    if (supportsPopover) {
      contactPopup.showPopover()
    } else {
      contactPopup.classList.add('visible')
      setExpanded(true)
    }
  }

  const closeContactPopup = () => {
    if (!isOpen()) return
    if (supportsPopover) {
      contactPopup.hidePopover()
    } else {
      contactPopup.classList.remove('visible')
      setExpanded(false)
    }
  }

  if (supportsPopover) {
    contactPopup.addEventListener('toggle', (event) => {
      const open = typeof event.newState === 'string'
        ? event.newState === 'open'
        : isOpen()
      setExpanded(open)
    })
  } else {
    contactToggle.addEventListener('click', () => {
      if (isOpen()) closeContactPopup()
      else openContactPopup()
    })

    document.addEventListener('click', (event) => {
      if (isOpen() && !floatingLogo.contains(event.target)) closeContactPopup()
    })
  }

  floatingLogo.addEventListener('pointerenter', (event) => {
    if (event.pointerType !== 'touch' && window.matchMedia('(hover: hover)').matches) openContactPopup()
  })

  floatingLogo.addEventListener('pointerleave', (event) => {
    if (event.pointerType !== 'touch' && !floatingLogo.contains(document.activeElement)) closeContactPopup()
  })

  floatingLogo.addEventListener('focusout', (event) => {
    if (event.relatedTarget && !floatingLogo.contains(event.relatedTarget)) closeContactPopup()
  })

  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && isOpen()) {
      closeContactPopup()
      contactToggle.focus()
    }
  })
})
