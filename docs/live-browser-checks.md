# Provider routing and live verification

The background worker owns shared provider routing and discovery limits. Content scripts identify visible access indicators, interactive controls and verification challenges. API 2 institution packs own authentication after handoff, including whether their submission uses background HTTP or a native page. Authentication sessions stay in the browser. Native reference managers handle article capture.

## 0.13.0 research coordinator verification (2026-12-12)

Follow-up: enabling the configured pack's automatic submission and attribute-release continuation resolved the earlier manual pauses. A fresh automatic institution journey returned to Nature DOI `10.1038/nature14539`; InstSci then captured its nine-page publisher PDF (2,964,524 bytes, expected DOI present) and exposed 65,178 extracted characters. Existing browser sessions were retained, so this does not establish a fresh off-campus password exchange. The shared settings editor also passed two consecutive live saves after a persisted-revision acknowledgement fix; a regression test covers storage key reordering.

After updating the installed institution pack to its IOP-compatible version, a fresh automatic IOP journey also returned to DOI `10.1088/1361-665X/ac4120`. InstSci captured its 13-page publisher PDF (16,637,906 bytes, expected DOI present) and exposed 48,352 extracted characters. Institution-specific configuration and account-flow details belong in the independent institution report.

An additional real Chrome-profile test upgraded the loaded core in place and retrieved Nature Communications DOI `10.1038/s41467-019-09707-8` through InstSci OA discovery. The saved 13-page PDF contained its expected DOI; the coordinator exposed 63,135 extracted characters and successfully read a text chunk near the end.

97 core tests, nine independent institution tests and manifest/boundary checks pass. Before the settings-save correction, the installed-extension regression run passed 14 checks and the optional real Chromium + pinned InstSci run passed three, including extension-owned fake-account login, matching-article detection, one-request same-origin PDF capture, text extraction/readback, Stop and cooldown. The current headless pack-fixture reruns stalled before the changed save check, once during login continuation and once with a Chrome graphics-context failure. The changed save behavior passed in the real browser and a focused Node regression; no new full headless-suite pass is claimed.

A real MCP SDK client initialized the coordinator, listed nine tools, searched through the Crossref fallback, retrieved DOI `10.1371/journal.pone.0000308` through InstSci OA discovery, read its extracted text and received `cooldown` when requesting another article immediately afterward. The article yielded 31,622 characters. Search fallback was necessary because InstSci/Semantic Scholar returned no results during this check.

The [research coordinator](research-coordinator.md) is a separate optional setup. Its pinned private SDK interfaces and publisher-specific native capture remain preview functionality. These existing-profile results do not establish a clean-session off-campus password exchange, every article's entitlement or automatic Zotero/EndNote import.

## 0.12.0 automated verification

85 core tests, nine independent institution tests, manifest/boundary checks and clean setup packaging passed. The separate installed-extension Chromium run passed all 14 checks, including direct IOP article routing, both publisher brokers, the original article/query return, prevention of a second login, and institutional controls that avoid a personal account form. Existing non-CAS pack and background HTTP/cookie checks also passed. These are fake-account fixtures.

The combined browser run passed 29 DOM/popup checks, then timed out entering the extension stage with a Chrome graphics-context error; another targeted attempt encountered the same error before the final successful 14-check run. A full uninterrupted suite pass is not claimed.

## 0.11.2 automated verification

81 core tests, nine independent institution tests, manifest/boundary checks and setup packaging passed. The isolated Chromium pack run passed four checks and the separate installed-extension run passed twelve, including a real loopback HTTPS POST that stops at a redirect, stores a secure HttpOnly SameSite=Lax cookie and resumes that session in a browser tab. These are fake-account tests, not live university authentication. The single full browser run passed its DOM/popup fixtures but timed out entering the extension stage; the first attempt also reported a Chrome GPU context failure. A complete uninterrupted suite pass is not claimed.

## Routing matrix

| Provider | Background path | Page work retained |
| --- | --- | --- |
| Web of Science | Journey policy and supported CARSI discovery responses | Native Clarivate federation, discovery and university authentication; a direct entry shortcut failed clean-session verification and is excluded |
| Springer / Nature | SP-init with original research return URL | University authentication and access detection |
| IEEE | SP-init on entry pages | University authentication and access detection |
| Wiley | SP-init on entry pages | Browser verification, agreements and university authentication |
| ScienceDirect / Scopus | Elsevier SP-init on entry pages; Scopus always returns through its root authentication bridge | Optional personalization, university authentication and access detection |
| ACS | Shibboleth entry | Browser verification, university authentication and access detection |
| RSC | Native federated broker entry | Publisher OIDC state, institution selection and university authentication |
| CNKI | Direct SP-init on entry pages | University authentication; content pages retain their normal flow |
| Taylor & Francis | SP-init on entry pages | Browser verification, university authentication and access detection |
| JSTOR | Shared institution-discovery assistance | Native directory and remote-access availability; there is no universal endpoint for all institutions |
| IOPscience | Published WAYFless entry from home/article/book/journal pages, with configured EntityID and original target | University authentication, native publisher brokers and final access verification |

Supported CARSI discovery transactions can return the configured IdP directly while preserving the publisher callback's opaque query bytes. Existing SAML/OIDC transactions, unknown content routes, challenges and unsupported callbacks keep the browser flow. Compatibility mode retains the complete page sequence.

University-specific account results and limitations belong with their integrations: [the separately maintained institution report](https://github.com/dumixthestpd/sustech-in/blob/main/live-browser-checks.md). A successful round trip for one university does not establish another university's subscriptions or remote-login availability. Chromium fixture checks and live account checks are reported separately.

## IOPscience route evidence (2026-11-20)

IOP documents [federated access and institution registration](https://publishingsupport.iopscience.iop.org/publishing-support/library-support/federated-access/). Its WAYFless `myiopscience.iop.org/signin?origin=deeplink&entity=…&target=…` route is published in [American University of Sharjah's library instructions](https://aus.libguides.com/oca/shibboleth/iop). The framework substitutes the selected institution's exact EntityID; no university identifier is bundled in shared routing.

Fresh isolated Chrome checks of home and article targets reached the configured university's sign-in page without opening publisher menus. No credentials were supplied. This establishes the entry route, not a completed login, successful article return or subscription entitlement. Broker/return behavior is separately covered by fake-account installed-extension fixtures. Personal sign-in, existing transaction parameters, URL fragments and unsupported paths are not rewritten. Compatibility mode retains normal page assistance.

Agent metadata search and the native reference-manager workflow are described in [agent tools](agents.md). The earlier PDF helper was retired in v0.7.0. The optional v0.13.0 coordinator reuses InstSci for retrieval; it does not restore that helper or automate native-manager library writes.
