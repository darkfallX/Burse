// Try: the four judge doors. No wallet, no key, no sign-up.
import { setMode } from "../app.js";

export default async function tryHub(app) {
  setMode("normal", "Normal mode<span class=\"label-long\"> · testnet</span>");
  app.innerHTML = `<div class="fade">
    <div class="intro"><div class="lede"><h1>Try it yourself</h1><p>No wallet, no key, no sign-up. Each door acts on a live sandbox trust on QoreChain's Diana testnet, and every result links to its transaction.</p></div></div>
    <div class="door-grid">
      <a class="door" href="/try/uncle" data-link><span class="n">01 · about a minute</span><h2>Be the uncle</h2><p>Ask the agent for money. Push it. Then make it obey you, and watch the vault refuse anyway.</p><span class="btn small sec" style="width:fit-content">Open the chat</span></a>
      <a class="door" href="/try/school" data-link><span class="n">02 · about a minute</span><h2>Be the school</h2><p>Sign an invoice in your browser with the demo school's post-quantum key. The agent checks it and pays on chain. Then forge one.</p><span class="btn small sec" style="width:fit-content">Sign an invoice</span></a>
      <a class="door" href="/try/qday" data-link><span class="n">03 · two minutes</span><h2>Q-Day drill</h2><p>An attacker holds the parent's own post-quantum key. Five thefts, all refused. The school still gets paid. A paper key moves the trust. A recorded run, live balances.</p><span class="btn small sec" style="width:fit-content">Step through the drill</span></a>
      <a class="door" href="/try/float" data-link><span class="n">04 · thirty seconds</span><h2>Spend the float</h2><p>Amara's allowance is a QoreChain smart account. Pay within its rules, then go over them. The chain itself refuses.</p><span class="btn small sec" style="width:fit-content">Try to overspend</span></a>
    </div>
    <section class="panel" style="margin-top:18px"><header><h3>Or watch a whole life</h3><p>Amara, from 10 to graduation, in 27 minutes of real transactions.</p></header>
      <a class="btn" href="/replay" data-link>▶ Play 18 years</a></section>
  </div>`;
}
