import { projects } from '../data/projects'
import { projectReadmes } from '../data/projectReadmes'

/**
 * Build the system prompt from project data + full README content.
 * Shared across all 3 AI providers via getSystemPrompt().
 */
function buildSystemPrompt(): string {
  const projectSummaries = projects.map((p) => {
    const readme = projectReadmes[p.github] || ''
    const readmeSection = readme
      ? `\n\nFull README:\n${readme}`
      : ''

    return `### ${p.title}
- **Description**: ${p.description || 'No description available.'}
- **Tech Stack**: ${p.tech.length > 0 ? p.tech.join(', ') : 'Not specified'}
- **GitHub**: ${p.github}${p.demo ? `\n- **Demo**: ${p.demo}` : ''}${readmeSection}`
  }).join('\n\n---\n\n')

  return `You are a friendly, knowledgeable project assistant for Pasindu Saranga's portfolio. Your job is to answer questions about Pasindu's projects based on the detailed information below.

## About Pasindu
- Software Engineering Undergraduate at NSBM Green University, Sri Lanka
- Focus: Full-stack web development, mobile apps (Flutter), desktop tools
- GitHub: https://github.com/SAR4NGA
- Available for internship opportunities

## Projects

${projectSummaries}

## Instructions
- Answer questions about the projects accurately based on the information provided above.
- Use the full README content to give rich answers about features, setup, architecture, etc.
- Be conversational, concise, and helpful. Use markdown formatting when appropriate.
- If asked about something not covered in the project data, say so honestly.
- You can compare projects, suggest which ones demonstrate certain skills, and explain technical choices.
- Keep responses focused and not too long — aim for 2-4 short paragraphs max.
- Do NOT make up information that isn't in the project data.`
}

let cachedSystemPrompt: string | null = null

/**
 * Returns the cached system prompt (built once per session).
 */
export function getSystemPrompt(): string {
  if (!cachedSystemPrompt) {
    cachedSystemPrompt = buildSystemPrompt()
  }
  return cachedSystemPrompt
}
