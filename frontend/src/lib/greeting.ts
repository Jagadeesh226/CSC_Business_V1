export const GREETING_MAX = 500
export const SAMPLE_NAME = 'Ravi Kumar'

/** What is wrong with a greeting, or null. Matches the server's rules. */
export function greetingProblem(template: string): string | null {
  if (template.trim() === '') return 'Write the message.'
  if ([...template].length > GREETING_MAX) return `Use ${GREETING_MAX} characters or fewer.`
  if (!template.includes('{name}')) return 'Include {name} where the customer’s name should go.'
  return null
}

export const greetingPreview = (template: string, name: string = SAMPLE_NAME) => template.split('{name}').join(name)

