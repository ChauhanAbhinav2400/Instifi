# URL-based routing rules

The console is a set of routes, not a single page with hidden state. Anything a
user can share, bookmark, reload, or reach with the back button belongs in the
URL. State that lives only in `useState` disappears on reload and cannot be
linked from a decision, an HCS message, or a chat reply.

Use `useRouter()` from `src/router.tsx` for path params, the query string and
navigation.

## What belongs in the URL

| Kind | Where | Example |
|---|---|---|
| Resource selection | path param | `/marketplace/42`, `/agents/3`, `/loans/7` |
| Filters | query | `/activity?filter=decisions` |
| Sorting | query | `/marketplace?sort=aprBps` |
| Pagination | query | `/activity?page=2` |
| Tabs | query | `/economics?tab=revenue` |
| Open dialog that can be deep-linked | query | `/marketplace/42?offer=9` |

## What stays in component state

Transient UI that nobody would link to:

- hover, focus, copy-button feedback
- a form draft before it is submitted
- "paused" on the live activity stream
- a wallet-connect popover

If you are unsure, ask: *would a reload losing this be a bug?* If yes, it goes
in the URL.

## Patterns

### Read a path param

```tsx
const { params } = useRouter();
const requestId = params.requestId; // /marketplace/:requestId
```

### Read and write a filter

```tsx
const { query, navigate } = useRouter();
const filter = query.get("filter") ?? "all";

const setFilter = (next: string) => {
  const params = new URLSearchParams(query);
  params.set("filter", next);
  navigate(`/activity?${params.toString()}`, { replace: true });
};
```

Use `replace: true` for filter changes so the back button returns to the
previous page, not the previous filter value.

### Links instead of click handlers

```tsx
<Link to={`/marketplace/${request.offerId}`}>Review offer</Link>
```

Never wrap a `<div onClick={...}>` around navigation. Use `Link` so the browser
can open it in a new tab and screen readers announce it as a link.

### Nested resource

`/marketplace/:requestId?offer=:offerId` keeps the request in the path and the
selected offer in the query. Opening the URL restores the same view.

## Do not

- Keep a selected request or agent in `useState` (`const [selected, setSelected]`).
  The detail view must be its own route.
- Encode filters only in component state. `?status=OPEN` must survive reload.
- Add a router that re-renders the whole tree on every keystroke without
  `replace`.
- Put secrets, signatures or one-time tokens in the URL.

## Migration checklist

- [ ] The selected resource has a route and `params` is read from `useRouter`.
- [ ] Every filter, sort and tab round-trips through `query`.
- [ ] Reloading the page restores the same view.
- [ ] Back and forward move between views, not just between pages.
- [ ] Detail links can be opened in a new tab.
- [ ] `document.title` still reflects the route (`ROUTES[].title`).
