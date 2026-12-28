import { describe, expect, it } from 'vitest';
import { renderMarkdown } from '#lib/markdown';

describe('renderMarkdown (markdown → sanitized HTML)', () => {
	describe('renders the allowlisted markdown', () => {
		it('renders inline emphasis', () => {
			expect(renderMarkdown('Hello **world** and *x*')).toBe(
				'<p>Hello <strong>world</strong> and <em>x</em></p>\n'
			);
		});

		it('renders headings, lists, paragraphs, breaks', () => {
			const html = renderMarkdown('# T\n\n- a\n- b\n\ntext\ntext');
			expect(html).toContain('<h1>T</h1>');
			expect(html).toContain('<ul>\n<li>a</li>\n<li>b</li>\n</ul>');
			// marked's default breaks:false renders the soft break as a
			// literal newline (no <br>)
			expect(html).toContain('<p>text\ntext</p>');
		});

		it('renders code and tables', () => {
			const html = renderMarkdown('| a | b |\n| - | - |\n| 1 | 2 |\n\n`code`');
			expect(html).toContain('<table>');
			expect(html).toContain('<th>a</th>');
			expect(html).toContain('<td>2</td>');
			expect(html).toContain('<code>code</code>');
		});

		it('renders blockquote and hr', () => {
			const html = renderMarkdown('> quoted\n\n---');
			expect(html).toContain('<blockquote>\n<p>quoted</p>\n</blockquote>');
			expect(html).toContain('<hr>');
		});
	});

	describe('links: only safe targets survive', () => {
		it('keeps https:// targets', () => {
			expect(renderMarkdown('[x](https://example.com/a?b=1)')).toBe(
				'<p><a href="https://example.com/a?b=1">x</a></p>\n'
			);
		});

		it('keeps http://, same-document relative, dot-relative and fragment targets', () => {
			for (const href of ['http://example.com', '/relative/path', './rel', '../up', '#section']) {
				expect(renderMarkdown(`[x](${href})`)).toBe(`<p><a href="${href}">x</a></p>\n`);
			}
		});

		it('strips the href of javascript: targets (the element stays)', () => {
			const html = renderMarkdown('[x](javascript:alert(1))');
			expect(html).not.toContain('javascript:');
			expect(html).toContain('<a>x</a>');
		});

		it('strips protocol-relative, ftp: and data: targets', () => {
			for (const href of ['//evil.com/x', 'ftp://example.com', 'data:text/html,x']) {
				const html = renderMarkdown(`[x](${href})`);
				expect(html, href).not.toContain('href=');
				expect(html, href).toContain('<a>x</a>');
			}
		});
	});

	describe('XSS surface: anything outside the allowlist is stripped', () => {
		it('removes script tags entirely', () => {
			expect(renderMarkdown('<script>alert(1)</script>')).toBe('');
			// the paragraph wrapper survives; only the script (and its
			// payload) is stripped
			expect(renderMarkdown('a <script>throw 1</script> b')).toBe('<p>a  b</p>\n');
		});

		it('removes non-allowlisted elements (img, div, iframe, style, object)', () => {
			for (const tag of ['img', 'div', 'iframe', 'style', 'object', 'form', 'input', 'video']) {
				const html = renderMarkdown(`<${tag} src="x" onload="alert(1)">`);
				expect(html, tag).not.toContain(`<${tag}`);
			}
		});

		it('removes event handlers and non-allowlisted attributes', () => {
			const html = renderMarkdown(
				'[x](https://example.com) with <p onclick="alert(1)" data-x="1">hi</p>'
			);
			expect(html).not.toMatch(/onclick|data-x|on\w+=/);
			expect(html).toContain('href="https://example.com"');
		});

		it('removes style attributes and embedded CSS', () => {
			const html = renderMarkdown('<p style="background:url(javascript:alert(1))">hi</p>');
			expect(html).toContain('<p>hi</p>');
			expect(html).not.toMatch(/style=|javascript:/i);
		});

		it('survives nested payloads in allowed tags', () => {
			expect(renderMarkdown('**<img src=x onerror=alert(1)>**')).toBe('<p><strong></strong></p>\n');
			expect(renderMarkdown('[<script>alert(1)</script>](javascript:alert(1))')).toBe(
				'<p><a></a></p>\n'
			);
		});

		it('does not allow data: URIs in kept attributes', () => {
			expect(renderMarkdown('[x](https://example.com)')).not.toMatch(/data:/i);
		});
	});
});
