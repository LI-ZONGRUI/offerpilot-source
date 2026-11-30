import { useLayoutEffect, useRef, useState } from 'react'

const DURATION = 3.8
const COLORS = ['#4f46e5', '#006bff', '#7c3aed', '#60a5fa', '#6366f1']
const TAU = Math.PI * 2

type Point = { x: number; y: number }
type Particle = {
  sx: number
  sy: number
  node: number
  delay: number
  size: number
  drift: number
  color: string
  seed: number
}

const clamp = (value: number, min = 0, max = 1) => Math.min(max, Math.max(min, value))
const lerp = (a: number, b: number, t: number) => a + (b - a) * t
const smooth = (a: number, b: number, value: number) => {
  const x = clamp((value - a) / (b - a))
  return x * x * (3 - 2 * x)
}
const easeOut = (value: number) => 1 - Math.pow(1 - clamp(value), 3)
const easeInOut = (value: number) => {
  const x = clamp(value)
  return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2
}

function seededRandom(seed: number) {
  let value = seed >>> 0
  return () => {
    value += 0x6d2b79f5
    let t = value
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function roundedRectPath(c: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  const radius = Math.min(r, w / 2, h / 2)
  c.beginPath()
  c.moveTo(x + radius, y)
  c.arcTo(x + w, y, x + w, y + h, radius)
  c.arcTo(x + w, y + h, x, y + h, radius)
  c.arcTo(x, y + h, x, y, radius)
  c.arcTo(x, y, x + w, y, radius)
  c.closePath()
}

function cubicPoint(p0: Point, p1: Point, p2: Point, p3: Point, t: number): Point {
  const u = 1 - t
  return {
    x: u * u * u * p0.x + 3 * u * u * t * p1.x + 3 * u * t * t * p2.x + t * t * t * p3.x,
    y: u * u * u * p0.y + 3 * u * u * t * p1.y + 3 * u * t * t * p2.y + t * t * t * p3.y,
  }
}

function shouldPlayOpening() {
  if (typeof window === 'undefined' || window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    return false
  }
  return true
}

function mountOpening(host: HTMLDivElement, onFinish: () => void) {
  const root = document.createElement('section')
  root.className = 'opening-intro'
  root.dataset.direction = 'orbit'
  root.setAttribute('aria-label', '从一张简历，到无限可能')
  root.innerHTML = `
    <canvas class="opening-canvas" aria-hidden="true"></canvas>
    <div class="opening-brand" role="status" aria-live="polite">
      <div class="opening-brand-lockup">
        <span class="opening-brand-mark" aria-hidden="true">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
            <path d="M4 8.5A2.5 2.5 0 0 1 6.5 6h11A2.5 2.5 0 0 1 20 8.5v9A2.5 2.5 0 0 1 17.5 20h-11A2.5 2.5 0 0 1 4 17.5z" />
            <path d="M9 6V5a2 2 0 0 1 2-2h2a2 2 0 0 1 2 2v1M4 11h16M10 14h4" />
          </svg>
        </span>
        <span class="opening-brand-name">OfferPilot</span>
      </div>
      <span class="opening-brand-tagline">每一步，都离未来更近。</span>
    </div>
    <button class="opening-skip" type="button" aria-label="跳过开场动画">跳过 <kbd>Esc</kbd></button>
  `
  host.appendChild(root)

  const canvas = root.querySelector('canvas')!
  const brand = root.querySelector<HTMLDivElement>('.opening-brand')!
  const skip = root.querySelector<HTMLButtonElement>('.opening-skip')!
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('Canvas 2D unavailable')

  const app = host.closest('.app')
  const background = app
    ? Array.from(app.children).filter((element): element is HTMLElement => element !== host && element instanceof HTMLElement)
    : []
  const previousInert = background.map(element => element.inert)
  const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null
  background.forEach(element => { element.inert = true })
  skip.focus()

  let width = 0
  let height = 0
  let rafId = 0
  let playing = true
  let lastTick = 0
  let time = 0
  let finished = false
  let cleaned = false
  let particles: Particle[] = []

  const getLayout = () => {
    const mobile = width < 680
    const center = { x: width * (mobile ? 0.5 : 0.43), y: height * (mobile ? 0.43 : 0.47) }
    const resumeW = Math.min(mobile ? 148 : 232, Math.max(128, width * 0.19), height * 0.31)
    const resumeH = resumeW * 1.34
    const radiusX = Math.min(width * (mobile ? 0.35 : 0.31), mobile ? 150 : 430)
    const radiusY = Math.min(height * (mobile ? 0.24 : 0.28), mobile ? 190 : 250)
    const angles = [-158, -112, -66, -20, 26, 72, 118]
    const nodes = angles.map((deg) => {
      const angle = deg * Math.PI / 180
      return { x: center.x + Math.cos(angle) * radiusX, y: center.y + Math.sin(angle) * radiusY }
    })
    return {
      mobile,
      center,
      resumeW,
      resumeH,
      nodes,
      planeStart: { x: center.x + resumeW * 0.74, y: center.y - resumeH * 0.12 },
      planeEnd: { x: width * (mobile ? 0.76 : 0.79), y: height * (mobile ? 0.25 : 0.24) },
      nodeRadius: mobile ? 12 : 15,
      planeSize: mobile ? 58 : 82,
    }
  }

  const buildParticles = () => {
    const random = seededRandom(991 + 37)
    particles = Array.from({ length: width < 680 ? 118 : 176 }, (_, i) => ({
      sx: 0.12 + random() * 0.76,
      sy: 0.10 + random() * 0.80,
      node: i % 7,
      delay: random() * 0.24,
      size: 0.7 + random() * 1.8,
      drift: (random() - 0.5) * 28,
      color: COLORS[i % COLORS.length],
      seed: random() * TAU,
    }))
  }

  const resumePoint = (particle: Particle, layout: ReturnType<typeof getLayout>): Point => ({
    x: layout.center.x + (particle.sx - 0.5) * layout.resumeW,
    y: layout.center.y + (particle.sy - 0.5) * layout.resumeH,
  })

  const firstPath = (layout: ReturnType<typeof getLayout>, index: number, from: Point): Point[] => {
    const node = layout.nodes[index]
    const dx = node.x - from.x
    const dy = node.y - from.y
    return [
      from,
      { x: from.x + dx * 0.28 - dy * 0.18, y: from.y + dy * 0.28 + dx * 0.063 },
      { x: from.x + dx * 0.76 + dy * 0.081, y: from.y + dy * 0.76 - dx * 0.0504 },
      node,
    ]
  }

  const secondPath = (layout: ReturnType<typeof getLayout>, index: number, to: Point): Point[] => {
    const node = layout.nodes[index]
    const dx = to.x - node.x
    const dy = to.y - node.y
    return [
      node,
      { x: node.x + dx * 0.26 - dy * -0.16, y: node.y + dy * 0.26 + dx * -0.16 },
      { x: node.x + dx * 0.74 + dy * -0.064, y: node.y + dy * 0.74 - dy * -0.056 },
      to,
    ]
  }

  const pathPosition = (path: Point[], t: number) => cubicPoint(path[0], path[1], path[2], path[3], t)

  const tracePath = (path: Point[], progress: number, alpha: number) => {
    if (progress <= 0 || alpha <= 0) return
    const steps = Math.max(2, Math.ceil(46 * progress))
    ctx.save()
    ctx.globalAlpha = alpha
    ctx.strokeStyle = '#6d67f6'
    ctx.lineWidth = 1.05
    ctx.lineCap = 'round'
    ctx.lineJoin = 'round'
    ctx.beginPath()
    const first = pathPosition(path, 0)
    ctx.moveTo(first.x, first.y)
    for (let i = 1; i <= steps; i++) {
      const point = pathPosition(path, progress * i / steps)
      ctx.lineTo(point.x, point.y)
    }
    ctx.stroke()
    ctx.restore()
  }

  const drawModuleIcon = (index: number, x: number, y: number, size: number, alpha: number) => {
    ctx.save()
    ctx.translate(x, y)
    ctx.globalAlpha = alpha
    ctx.strokeStyle = '#4f46e5'
    ctx.fillStyle = '#4f46e5'
    ctx.lineWidth = Math.max(1.2, size * 0.075)
    ctx.lineCap = 'round'
    ctx.lineJoin = 'round'
    const s = size
    ctx.beginPath()
    if (index === 0) {
      ctx.moveTo(-s * 0.24, -s * 0.32); ctx.lineTo(s * 0.05, -s * 0.32); ctx.lineTo(s * 0.26, -s * 0.10); ctx.lineTo(s * 0.26, s * 0.33); ctx.lineTo(-s * 0.24, s * 0.33); ctx.closePath()
      ctx.moveTo(s * 0.04, -s * 0.32); ctx.lineTo(s * 0.04, -s * 0.09); ctx.lineTo(s * 0.26, -s * 0.09)
      ctx.moveTo(-s * 0.13, s * 0.02); ctx.lineTo(s * 0.13, s * 0.02)
      ctx.moveTo(-s * 0.13, s * 0.17); ctx.lineTo(s * 0.13, s * 0.17)
    } else if (index === 1) {
      ctx.moveTo(-s * 0.30, -s * 0.23); ctx.lineTo(s * 0.30, -s * 0.23)
      ctx.moveTo(-s * 0.30, s * 0.23); ctx.lineTo(s * 0.30, s * 0.23)
      ctx.moveTo(-s * 0.10, -s * 0.23); ctx.lineTo(-s * 0.10, s * 0.23)
      ctx.arc(-s * 0.10, -s * 0.06, s * 0.07, 0, TAU)
      ctx.arc(s * 0.13, s * 0.07, s * 0.07, 0, TAU)
    } else if (index === 2) {
      ctx.arc(-s * 0.06, -s * 0.06, s * 0.23, 0, TAU)
      ctx.moveTo(s * 0.11, s * 0.11); ctx.lineTo(s * 0.31, s * 0.31)
    } else if (index === 3) {
      roundedRectPath(ctx, -s * 0.28, -s * 0.32, s * 0.56, s * 0.64, s * 0.06)
      ctx.moveTo(-s * 0.16, -s * 0.12); ctx.lineTo(s * 0.16, -s * 0.12)
      ctx.moveTo(-s * 0.16, s * 0.04); ctx.lineTo(s * 0.16, s * 0.04)
      ctx.moveTo(-s * 0.16, s * 0.20); ctx.lineTo(s * 0.05, s * 0.20)
    } else if (index === 4) {
      roundedRectPath(ctx, -s * 0.30, -s * 0.27, s * 0.60, s * 0.56, s * 0.06)
      ctx.moveTo(-s * 0.30, -s * 0.10); ctx.lineTo(s * 0.30, -s * 0.10)
      ctx.moveTo(-s * 0.15, -s * 0.34); ctx.lineTo(-s * 0.15, -s * 0.20)
      ctx.moveTo(s * 0.15, -s * 0.34); ctx.lineTo(s * 0.15, -s * 0.20)
      ctx.rect(-s * 0.15, s * 0.04, s * 0.10, s * 0.10)
      ctx.rect(s * 0.05, s * 0.04, s * 0.10, s * 0.10)
    } else if (index === 5) {
      roundedRectPath(ctx, -s * 0.28, -s * 0.32, s * 0.56, s * 0.64, s * 0.06)
      ctx.moveTo(-s * 0.15, -s * 0.11); ctx.lineTo(-s * 0.07, -s * 0.02); ctx.lineTo(s * 0.04, -s * 0.14)
      ctx.moveTo(-s * 0.15, s * 0.10); ctx.lineTo(-s * 0.07, s * 0.19); ctx.lineTo(s * 0.04, s * 0.07)
      ctx.moveTo(s * 0.10, -s * 0.06); ctx.lineTo(s * 0.18, -s * 0.06)
      ctx.moveTo(s * 0.10, s * 0.14); ctx.lineTo(s * 0.18, s * 0.14)
    } else {
      ctx.moveTo(-s * 0.29, -s * 0.23); ctx.quadraticCurveTo(-s * 0.30, -s * 0.34, -s * 0.16, -s * 0.34); ctx.lineTo(s * 0.19, -s * 0.34); ctx.quadraticCurveTo(s * 0.32, -s * 0.34, s * 0.29, -s * 0.20); ctx.lineTo(s * 0.29, s * 0.15); ctx.quadraticCurveTo(s * 0.28, s * 0.28, s * 0.14, s * 0.28); ctx.lineTo(-s * 0.03, s * 0.28); ctx.lineTo(-s * 0.17, s * 0.39); ctx.lineTo(-s * 0.14, s * 0.28); ctx.lineTo(-s * 0.28, s * 0.28); ctx.quadraticCurveTo(-s * 0.29, s * 0.28, -s * 0.29, s * 0.15); ctx.closePath()
      ctx.moveTo(-s * 0.15, -s * 0.08); ctx.lineTo(s * 0.14, -s * 0.08)
      ctx.moveTo(-s * 0.15, s * 0.07); ctx.lineTo(s * 0.08, s * 0.07)
    }
    ctx.stroke()
    ctx.restore()
  }

  const drawNodes = (layout: ReturnType<typeof getLayout>, t: number) => {
    const appear = smooth(0.82, 1.30, t)
    const fade = 1 - smooth(2.10, 2.55, t)
    const alpha = appear * fade
    if (alpha <= 0) return
    layout.nodes.forEach((node, index) => {
      const local = smooth(0.82 + index * 0.035, 1.20 + index * 0.035, t)
      const scale = easeOut(local)
      ctx.save()
      ctx.globalAlpha = alpha * local
      ctx.shadowColor = 'rgba(79,70,229,.16)'
      ctx.shadowBlur = 18
      ctx.shadowOffsetY = 7
      ctx.fillStyle = 'rgba(255,255,255,.94)'
      ctx.strokeStyle = 'rgba(99,102,241,.26)'
      ctx.lineWidth = 1
      ctx.beginPath()
      ctx.arc(node.x, node.y, layout.nodeRadius * scale, 0, TAU)
      ctx.fill()
      ctx.stroke()
      ctx.restore()
      drawModuleIcon(index, node.x, node.y, layout.nodeRadius * 1.10 * scale, alpha * local)
    })
  }

  const drawResume = (layout: ReturnType<typeof getLayout>, t: number) => {
    const appear = 0.48 + 0.52 * smooth(0, 0.48, t)
    const dissolve = smooth(0.64, 1.22, t)
    const alpha = appear * (1 - dissolve)
    if (alpha <= 0) return
    const w = layout.resumeW
    const h = layout.resumeH
    const yOffset = (1 - easeOut(appear)) * 34 + Math.sin(t * 2.2) * 2.2 * (1 - dissolve)
    const rotation = -0.045 + (1 - appear) * 0.035
    const scale = 0.94 + appear * 0.06 - dissolve * 0.04
    ctx.save()
    ctx.translate(layout.center.x, layout.center.y + yOffset)
    ctx.rotate(rotation)
    ctx.scale(scale, scale)
    ctx.globalAlpha = alpha
    ctx.shadowColor = 'rgba(15,23,42,.13)'
    ctx.shadowBlur = 34
    ctx.shadowOffsetY = 18
    roundedRectPath(ctx, -w / 2, -h / 2, w, h, Math.max(14, w * 0.075))
    ctx.fillStyle = '#ffffff'
    ctx.fill()
    ctx.shadowColor = 'transparent'
    ctx.strokeStyle = 'rgba(148,163,184,.30)'
    ctx.lineWidth = 1
    ctx.stroke()

    const left = -w / 2 + w * 0.10
    const top = -h / 2 + h * 0.085
    const mark = w * 0.115
    roundedRectPath(ctx, left, top, mark, mark, mark * 0.30)
    ctx.fillStyle = '#2563eb'
    ctx.fill()
    ctx.strokeStyle = '#fff'
    ctx.lineWidth = Math.max(1.2, w * 0.009)
    ctx.beginPath()
    ctx.moveTo(left + mark * 0.28, top + mark * 0.43)
    ctx.lineTo(left + mark * 0.72, top + mark * 0.43)
    ctx.lineTo(left + mark * 0.72, top + mark * 0.72)
    ctx.lineTo(left + mark * 0.28, top + mark * 0.72)
    ctx.closePath()
    ctx.moveTo(left + mark * 0.40, top + mark * 0.43)
    ctx.lineTo(left + mark * 0.40, top + mark * 0.31)
    ctx.lineTo(left + mark * 0.60, top + mark * 0.31)
    ctx.lineTo(left + mark * 0.60, top + mark * 0.43)
    ctx.stroke()

    ctx.fillStyle = '#0f172a'
    roundedRectPath(ctx, left + mark * 1.32, top + mark * 0.12, w * 0.31, mark * 0.19, mark * 0.08)
    ctx.fill()
    ctx.fillStyle = '#cbd5e1'
    roundedRectPath(ctx, left + mark * 1.32, top + mark * 0.46, w * 0.22, mark * 0.12, mark * 0.05)
    ctx.fill()

    const avatarY = top + h * 0.14
    ctx.beginPath()
    ctx.arc(left + w * 0.055, avatarY, w * 0.044, 0, TAU)
    ctx.fillStyle = '#e0e7ff'
    ctx.fill()
    ctx.fillStyle = '#4f46e5'
    roundedRectPath(ctx, left + w * 0.14, avatarY - h * 0.025, w * 0.43, h * 0.025, h * 0.012)
    ctx.fill()
    ctx.fillStyle = '#dbe3ef'
    roundedRectPath(ctx, left + w * 0.14, avatarY + h * 0.018, w * 0.30, h * 0.015, h * 0.007)
    ctx.fill()

    const sections = [0.36, 0.57, 0.76]
    sections.forEach((ratio, sectionIndex) => {
      const y = -h / 2 + h * ratio
      ctx.fillStyle = sectionIndex === 0 ? '#4f46e5' : '#94a3b8'
      roundedRectPath(ctx, left, y, w * (sectionIndex === 0 ? 0.20 : 0.16), h * 0.022, h * 0.008)
      ctx.fill()
      for (let row = 0; row < 3; row++) {
        const lineY = y + h * 0.058 + row * h * 0.047
        const lineW = w * (row === 2 ? 0.53 : 0.72 - row * 0.07)
        ctx.fillStyle = row === 0 ? '#cbd5e1' : '#e2e8f0'
        roundedRectPath(ctx, left, lineY, lineW, h * 0.014, h * 0.006)
        ctx.fill()
      }
    })
    ctx.restore()
  }

  const drawPaths = (layout: ReturnType<typeof getLayout>, t: number) => {
    const firstProgress = smooth(0.58, 1.42, t)
    const secondProgress = smooth(1.48, 2.38, t)
    const fade = 1 - smooth(2.28, 2.72, t)
    for (let i = 0; i < 7; i++) {
      const from = { x: layout.center.x, y: layout.center.y }
      tracePath(firstPath(layout, i, from), clamp(firstProgress * 1.25 - i * 0.035), 0.24 * fade)
      tracePath(secondPath(layout, i, layout.planeStart), clamp(secondProgress * 1.35 - i * 0.045), 0.20 * fade)
    }
  }

  const planeTarget = (layout: ReturnType<typeof getLayout>, index: number): Point => {
    const row = index % 9
    const band = Math.floor(index / 9) % 3
    return {
      x: layout.planeStart.x + (row / 8 - 0.45) * layout.planeSize * 0.82,
      y: layout.planeStart.y + (band - 1) * layout.planeSize * 0.20 + (row / 8 - 0.5) * layout.planeSize * 0.20,
    }
  }

  const drawParticles = (layout: ReturnType<typeof getLayout>, t: number) => {
    const globalFade = 1 - smooth(2.62, 2.88, t)
    if (globalFade <= 0) return
    particles.forEach((particle, index) => {
      const start = resumePoint(particle, layout)
      const target = planeTarget(layout, index)
      const first = firstPath(layout, particle.node, start)
      const second = secondPath(layout, particle.node, target)
      const p1 = easeInOut(smooth(0.64 + particle.delay, 1.48 + particle.delay, t))
      const p2 = easeInOut(smooth(1.48 + particle.delay, 2.42 + particle.delay, t))
      let point: Point
      let alpha: number
      if (p1 < 1) {
        point = pathPosition(first, p1)
        point.y += Math.sin(p1 * Math.PI) * particle.drift * 0.18
        alpha = smooth(0.58 + particle.delay, 0.76 + particle.delay, t)
      } else {
        point = pathPosition(second, p2)
        point.y += Math.sin(p2 * Math.PI + particle.seed) * particle.drift * 0.12
        alpha = 1 - smooth(2.38 + particle.delay, 2.72 + particle.delay, t)
      }
      if (alpha <= 0) return
      ctx.save()
      ctx.globalAlpha = alpha * globalFade
      ctx.fillStyle = particle.color
      ctx.shadowColor = particle.color
      ctx.shadowBlur = 9 + particle.size * 2
      ctx.beginPath()
      ctx.arc(point.x, point.y, particle.size, 0, TAU)
      ctx.fill()
      ctx.restore()
    })
  }

  const drawPlaneTrail = (layout: ReturnType<typeof getLayout>, plane: Point, t: number, alpha: number) => {
    const flight = smooth(2.58, 3.24, t)
    if (flight <= 0 || alpha <= 0) return
    ctx.save()
    ctx.globalAlpha = alpha * (0.42 - flight * 0.14)
    ctx.lineCap = 'round'
    for (let i = 0; i < 3; i++) {
      const offset = (i - 1) * 8
      ctx.strokeStyle = i === 1 ? 'rgba(0,107,255,.65)' : 'rgba(124,58,237,.36)'
      ctx.lineWidth = i === 1 ? 2.2 : 1.1
      ctx.beginPath()
      ctx.moveTo(plane.x - layout.planeSize * 0.36, plane.y + layout.planeSize * 0.13 + offset)
      ctx.bezierCurveTo(
        plane.x - layout.planeSize * 0.92,
        plane.y + layout.planeSize * 0.34 + offset,
        plane.x - layout.planeSize * (1.5 + flight * 0.5),
        plane.y + layout.planeSize * 0.02 + offset,
        plane.x - layout.planeSize * (2.1 + flight * 0.7),
        plane.y - layout.planeSize * 0.20 + offset,
      )
      ctx.stroke()
    }
    ctx.restore()
  }

  const drawPlane = (layout: ReturnType<typeof getLayout>, t: number) => {
    const formation = smooth(2.12, 2.68, t)
    if (formation <= 0) return
    const flight = smooth(2.58, 3.24, t)
    const x = lerp(layout.planeStart.x, layout.planeEnd.x, flight)
    const y = lerp(layout.planeStart.y, layout.planeEnd.y, flight) - Math.sin(flight * Math.PI) * height * 0.025
    const size = layout.planeSize * (0.32 + formation * 0.68) * (1 - flight * 0.20)
    const rotation = -0.12 - flight * 0.22
    const alpha = smooth(2.12, 2.50, t) * (1 - smooth(3.34, 3.68, t))

    drawPlaneTrail(layout, { x, y }, t, alpha)
    ctx.save()
    ctx.translate(x, y)
    ctx.rotate(rotation)
    ctx.scale(size / 82, size / 82)
    ctx.globalAlpha = alpha
    ctx.shadowColor = 'rgba(79,70,229,.28)'
    ctx.shadowBlur = 26
    ctx.shadowOffsetY = 12

    const leftGradient = ctx.createLinearGradient(-42, -30, 18, 20)
    leftGradient.addColorStop(0, '#eef2ff')
    leftGradient.addColorStop(0.52, '#c7d2fe')
    leftGradient.addColorStop(1, '#a5b4fc')
    ctx.fillStyle = leftGradient
    ctx.beginPath()
    ctx.moveTo(54, 0); ctx.lineTo(-42, -30); ctx.lineTo(-17, 3); ctx.closePath(); ctx.fill()

    const rightGradient = ctx.createLinearGradient(-38, 30, 54, 0)
    rightGradient.addColorStop(0, '#dbeafe')
    rightGradient.addColorStop(0.55, '#ffffff')
    rightGradient.addColorStop(1, '#e0e7ff')
    ctx.fillStyle = rightGradient
    ctx.beginPath()
    ctx.moveTo(54, 0); ctx.lineTo(-17, 3); ctx.lineTo(-38, 32); ctx.closePath(); ctx.fill()

    ctx.shadowColor = 'transparent'
    ctx.fillStyle = '#6366f1'
    ctx.globalAlpha = alpha * 0.72
    ctx.beginPath()
    ctx.moveTo(54, 0); ctx.lineTo(-17, 3); ctx.lineTo(-4, 12); ctx.closePath(); ctx.fill()

    ctx.globalAlpha = alpha * 0.45
    ctx.strokeStyle = '#ffffff'
    ctx.lineWidth = 0.9
    ctx.beginPath()
    ctx.moveTo(48, -1); ctx.lineTo(-36, -26); ctx.moveTo(48, 2); ctx.lineTo(-33, 28)
    ctx.stroke()
    ctx.restore()
  }

  const drawAtmosphere = (layout: ReturnType<typeof getLayout>, t: number) => {
    const pulse = smooth(0.58, 1.40, t) * (1 - smooth(2.35, 2.95, t))
    if (pulse <= 0) return
    ctx.save()
    const glow = ctx.createRadialGradient(layout.center.x, layout.center.y, 10, layout.center.x, layout.center.y, layout.resumeW * 1.55)
    glow.addColorStop(0, `rgba(99,102,241,${0.10 * pulse})`)
    glow.addColorStop(0.52, `rgba(0,107,255,${0.045 * pulse})`)
    glow.addColorStop(1, 'rgba(79,70,229,0)')
    ctx.fillStyle = glow
    ctx.fillRect(0, 0, width, height)
    ctx.restore()
  }

  const render = (t: number) => {
    time = clamp(t, 0, DURATION)
    ctx.clearRect(0, 0, width, height)
    const layout = getLayout()
    drawAtmosphere(layout, time)
    drawPaths(layout, time)
    drawResume(layout, time)
    drawNodes(layout, time)
    drawParticles(layout, time)
    drawPlane(layout, time)

    const brandIn = smooth(2.82, 3.22, time)
    const brandOut = 1 - smooth(3.42, 3.70, time)
    brand.style.opacity = (brandIn * brandOut).toFixed(3)
    brand.style.transform = `translate(-50%, calc(-50% + ${(1 - easeOut(brandIn)) * 18}px)) scale(${0.985 + easeOut(brandIn) * 0.015})`

    const transition = smooth(3.28, DURATION, time)
    root.style.opacity = '1'
    root.style.clipPath = transition > 0 ? `circle(${((1 - transition) * 150).toFixed(2)}% at 70% 30%)` : 'none'
    root.style.transform = `scale(${(1 + transition * 0.025).toFixed(4)})`
    root.style.filter = transition > 0 ? `blur(${(transition * 6).toFixed(2)}px)` : 'none'
  }

  const resize = () => {
    width = window.innerWidth
    height = window.innerHeight
    const dpr = Math.min(window.devicePixelRatio || 1, 2)
    canvas.width = Math.round(width * dpr)
    canvas.height = Math.round(height * dpr)
    canvas.style.width = `${width}px`
    canvas.style.height = `${height}px`
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    buildParticles()
    render(time)
  }

  const cleanup = () => {
    if (cleaned) return
    cleaned = true
    cancelAnimationFrame(rafId)
    window.removeEventListener('resize', resize)
    document.removeEventListener('keydown', onKeyDown, true)
    document.removeEventListener('visibilitychange', onVisibilityChange)
    skip.removeEventListener('click', finish)
    background.forEach((element, index) => { element.inert = previousInert[index] })
    root.remove()
    if (previousFocus?.isConnected) previousFocus.focus()
  }

  const finish = () => {
    if (finished) return
    finished = true
    playing = false
    cleanup()
    onFinish()
  }

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopImmediatePropagation()
      finish()
      return
    }
    event.stopPropagation()
  }
  const onVisibilityChange = () => {
    if (!playing || finished) return
    if (document.hidden) {
      cancelAnimationFrame(rafId)
      playing = false
    } else {
      playing = true
      lastTick = 0
      rafId = requestAnimationFrame(tick)
    }
  }
  const tick = (now: number) => {
    if (!playing || finished) return
    if (!lastTick) lastTick = now
    const elapsed = (now - lastTick) / 1000
    lastTick = now
    render(time + elapsed)
    if (time >= DURATION) {
      finish()
      return
    }
    rafId = requestAnimationFrame(tick)
  }

  resize()
  window.addEventListener('resize', resize, { passive: true })
  document.addEventListener('keydown', onKeyDown, true)
  document.addEventListener('visibilitychange', onVisibilityChange)
  skip.addEventListener('click', finish)
  render(0)
  rafId = requestAnimationFrame(tick)
  return cleanup
}

export function OpeningAnimation() {
  const hostRef = useRef<HTMLDivElement>(null)
  const [active, setActive] = useState(shouldPlayOpening)

  useLayoutEffect(() => {
    if (!active || !hostRef.current) return
    try {
      return mountOpening(hostRef.current, () => {
        document.documentElement.dataset.opening = 'done'
        setActive(false)
      })
    } catch {
      hostRef.current.replaceChildren()
      document.documentElement.dataset.opening = 'done'
      setActive(false)
    }
  }, [active])

  if (!active) return null
  return <div ref={hostRef} className="opening-host" data-opening="playing" />
}
