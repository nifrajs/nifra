function enhanceCopyButtons(): void {
  for (const button of document.querySelectorAll("[data-copy-command]")) {
    if (!(button instanceof HTMLButtonElement)) continue
    button.addEventListener("click", async () => {
      const command = button.dataset.copyCommand
      if (command === undefined) return
      try {
        await navigator.clipboard.writeText(command)
        button.dataset.copied = "true"
        window.setTimeout(() => {
          delete button.dataset.copied
        }, 2000)
      } catch {
        delete button.dataset.copied // clipboard denied - leave the button idle
      }
    })
  }
}

enhanceCopyButtons()

const hero = document.querySelector(".home-hero")
const field = hero?.querySelector(".field")
if (hero instanceof HTMLElement && field instanceof SVGElement) {
  const interactive = matchMedia("(pointer: fine) and (prefers-reduced-motion: no-preference)")
  hero.addEventListener("pointermove", (event) => {
    if (!interactive.matches) return
    const box = hero.getBoundingClientRect()
    field.style.setProperty("--dx", `${((event.clientX - box.left) / box.width - 0.5) * 38}px`)
    field.style.setProperty("--dy", `${((event.clientY - box.top) / box.height - 0.5) * 30}px`)
  })
  hero.addEventListener("pointerleave", () => {
    field.style.removeProperty("--dx")
    field.style.removeProperty("--dy")
  })
}
