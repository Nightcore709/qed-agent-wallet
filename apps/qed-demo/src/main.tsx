import { Component, type ReactNode, StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './styles/app.css'
import { App } from './app/App.tsx'
import { registerServiceWorker, updateWaiting } from './app/sw-register.ts'

/** If drawing a page fails, say so plainly. The money and the records live on the server and are not affected. */
class Boundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  override state: { error: Error | null } = { error: null }
  static getDerivedStateFromError(error: Error): { error: Error } { return { error } }
  override render(): ReactNode {
    if (!this.state.error) return this.props.children
    return (
      <main className="welcome stack">
        <h1>This page could not be drawn</h1>
        <p>The interface hit a fault while drawing this page. Your balances, instructions and records are held by the QED service, not by this page, and are unaffected. Anything QED was doing carries on.</p>
        <p className="small muted">The fault: {this.state.error.message}</p>
        <div className="row"><a className="btn fill" href="/">Open home</a><button type="button" className="btn" onClick={() => location.reload()}>Reload this page</button></div>
      </main>
    )
  }
}

createRoot(document.getElementById('root')!).render(<StrictMode><Boundary><App /></Boundary></StrictMode>)
if ('serviceWorker' in navigator) void registerServiceWorker(navigator.serviceWorker).then((r) => { const tell = (): void => { if (updateWaiting(r, navigator.serviceWorker.controller)) window.dispatchEvent(new CustomEvent('qed:update-ready', { detail: { apply: (): void => { navigator.serviceWorker.addEventListener('controllerchange', () => location.reload(), { once: true }); r.waiting?.postMessage('skip-waiting') } } })) }; tell(); r.addEventListener('updatefound', () => r.installing?.addEventListener('statechange', tell)) }).catch(() => undefined) // R17 platform: the installable app (public/sw.js), registered through the Trusted Types policy qed-sw (app/sw-register.ts); a new version is offered only when one waits and a worker already controls the page (updateWaiting); the update prompt is the interface's
