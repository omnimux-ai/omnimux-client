// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

describe('PR 1 panel layout styles', () => {
  it('positions the floating scroll-to-bottom button over messages-pane without shifting layout', () => {
    const styles = readFileSync(`${process.cwd()}/src/panel/styles.css`, 'utf8')
    const paneRule = styles.match(/\.messages-pane\s*\{([^}]*)\}/)?.[1]
    const btnRule = styles.match(/\.scroll-to-bottom\s*\{([^}]*)\}/)?.[1]

    expect(paneRule).toBeDefined()
    expect(paneRule).toMatch(/(?:^|\n)\s*position:\s*relative;/)
    expect(btnRule).toBeDefined()
    expect(btnRule).toMatch(/(?:^|\n)\s*position:\s*absolute;/)
  })

  it('renders QuestionCard prompt in normal flow while keeping legend screen-reader only and centers options', () => {
    const styles = readFileSync(`${process.cwd()}/src/panel/styles.css`, 'utf8')
    const legendRule = styles.match(/\.question-item legend\s*\{([^}]*)\}/)?.[1]
    const promptRule = styles.match(/\.question-prompt\s*\{([^}]*)\}/)?.[1]
    const optionRule = styles.match(/\.question-option\s*\{([^}]*)\}/)?.[1]

    expect(legendRule).toBeDefined()
    expect(legendRule).toMatch(/(?:^|\n)\s*position:\s*absolute;/)
    expect(promptRule).toBeDefined()
    expect(promptRule).toMatch(/(?:^|\n)\s*display:\s*flex;/)
    expect(optionRule).toBeDefined()
    expect(optionRule).toMatch(/(?:^|\n)\s*align-items:\s*center;/)
  })
})
