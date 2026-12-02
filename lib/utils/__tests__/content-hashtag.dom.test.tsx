import { render } from '@testing-library/react'
import { linkifyTagsAndMentions, renderContentWithLinks } from '../content'

describe('numeric #n is not a topic link', () => {
  it('keeps "#1" as plain text in a post body while linking real tags', () => {
    const { container } = render(
      <div>{renderContentWithLinks('the #1 trader on #BTC this week')}</div>
    )
    const links = Array.from(container.querySelectorAll('a')).map((a) => a.getAttribute('href'))
    expect(links).toEqual(['/search?q=btc'])
    expect(container).toHaveTextContent('the #1 trader on #BTC this week')
  })

  it('linkifyTagsAndMentions skips #261 but keeps surrounding text and mentions', () => {
    const { container } = render(<div>{linkifyTagsAndMentions('排名 #261 by @alice #比特币')}</div>)
    const links = Array.from(container.querySelectorAll('a')).map((a) => a.getAttribute('href'))
    expect(links).toEqual(['/u/alice', `/search?q=${encodeURIComponent('比特币')}`])
    expect(container).toHaveTextContent('排名 #261 by @alice #比特币')
  })
})
