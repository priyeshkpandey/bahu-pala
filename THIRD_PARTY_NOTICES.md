# Third-party notices

The public UI is built from these MIT-licensed projects (bundled via npm; license banners preserved):

| Project                                                                 | License     | Use                                                      |
| ----------------------------------------------------------------------- | ----------- | -------------------------------------------------------- |
| [Tabler](https://github.com/tabler/tabler) (`@tabler/core`)             | MIT         | UI framework (Bootstrap 5.3 based); selective SCSS build |
| [Bootstrap](https://github.com/twbs/bootstrap)                          | MIT         | Collapse, Tab and Toast JS modules                       |
| [Tabler Icons](https://github.com/tabler/tabler-icons)                  | MIT         | Icons (generated inline sprite of used icons only)       |
| [Inter](https://github.com/rsms/inter) via `@fontsource-variable/inter` | SIL OFL 1.1 | Self-hosted variable font (latin subset)                 |

Server/runtime dependencies (Hono, zod, nanoid, Google Cloud client libraries, `@anthropic-ai/sdk`, Apache ECharts in the admin bundle) are MIT or Apache-2.0; see each package's license in `node_modules`.
