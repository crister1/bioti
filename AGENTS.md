<!-- LOVABLE:BEGIN -->
> [!IMPORTANT]
> This project is connected to [Lovable](https://lovable.dev). Avoid rewriting
> published git history — force pushing, or rebasing/amending/squashing commits
> that are already pushed — as it rewrites history on Lovable's side and the
> user will likely lose their project history.
>
> Commits you push to the connected branch sync back to Lovable and show  up in
> the editor, so keep the branch in a working state.
<!-- LOVABLE:END -->
- BTC Two-Tier confluence modifier is applied only as a post-score adjustment in processSMCStream when `btc` candles are passed (crypto altcoins); callers load BTC via btc-context's 15s shared cache — keeps the core engines untouched and avoids per-pair BTC refetches.
