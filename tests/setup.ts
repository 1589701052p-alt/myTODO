import '@testing-library/jest-dom/vitest'
import { configure } from '@testing-library/react'

// 86 test files run as isolated workers; under that load the default 1 s
// findBy*/waitFor budget can expire while jsdom is still rendering the full
// App. Patience only — no assertion changes.
configure({ asyncUtilTimeout: 5000 })
