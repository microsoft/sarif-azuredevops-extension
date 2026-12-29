import { BuildArtifact } from 'azure-devops-extension-api/Build'
import * as JSZip from 'jszip'
import { getArtifactsFileEntries } from './build.getArtifactsFileEntries'
import { buildClient, getArtifactContentZip, mockCollectionId, mockOrganization } from './mockBuildClient'

jest.mock('azure-devops-extension-sdk', () => ({
	getHost: () => ({ name: mockOrganization, id: mockCollectionId }),
	getAccessToken: async () => 'token',
}))

const fetchMock = jest.fn()

beforeEach(() => {
	fetchMock.mockReset().mockImplementation(async (url: string, _options?: RequestInit) => ({
		status: 200,
		arrayBuffer: () => getArtifactContentZip(url),
	}))
	global.fetch = fetchMock as unknown as typeof fetch
	global.Headers = global.Headers ?? class extends Map<string, string> { append(k: string, v: string) { this.set(k, v) } } as unknown as typeof Headers
})

test('Artifacts are filtered correctly by name.', async () => {
	const files = await getArtifactsFileEntries(buildClient, '', 0)
	const logTexts = await Promise.all(files.map(async file => await file.contentsPromise))
	expect(logTexts).toHaveLength(8)
})

describe('Access token is only sent to the organization\'s Azure DevOps URLs.', () => {
	async function fetchedUrls(downloadUrl: string, type = 'Container') {
		const client = {
			getArtifacts: async () => [{ name: 'CodeAnalysisLogs', resource: { type, downloadUrl } }] as unknown as BuildArtifact[]
		}
		fetchMock.mockResolvedValueOnce({ status: 404 } as any)
		expect(await getArtifactsFileEntries(client, '', 0)).toEqual([])
		return fetchMock.mock.calls.map(([url]) => url)
	}

	test.each([
		`https://dev.azure.com/${mockOrganization}/project/_apis/build/builds/0/artifacts?artifactName=CodeAnalysisLogs&%24format=zip`,
		`https://dev.azure.com/CONTOSO/project/_apis/build/builds/0/artifacts?artifactName=CodeAnalysisLogs&%24format=zip`,
		`https://${mockOrganization}.visualstudio.com/project/_apis/build/builds/0/artifacts?artifactName=CodeAnalysisLogs&%24format=zip`,
		`https://artprodcus3.artifacts.visualstudio.com/A${mockCollectionId}/project/_apis/artifact/abc/content?format=zip`,
	])('Allowed: %s', async url => {
		expect(await fetchedUrls(url)).toEqual([url])
	})

	test.each([
		'https://example.com/contoso/project/_apis/build/builds/0/artifacts',
		'http://dev.azure.com/contoso/project/_apis/build/builds/0/artifacts',
		'https://dev.azure.com.example.com/contoso/project/_apis/build/builds/0/artifacts',
		'https://dev.azure.com@example.com/contoso/project/_apis/build/builds/0/artifacts',
		'https://dev.azure.com:8443/contoso/project/_apis/build/builds/0/artifacts',
		'https://dev.azure.com/contoso2/project/_apis/build/builds/0/artifacts',
		'https://dev.azure.com/other/project/_apis/build/builds/0/artifacts',
		'https://contoso.visualstudio.com.example.com/project/_apis/build/builds/0/artifacts',
		'https://other.visualstudio.com/project/_apis/build/builds/0/artifacts',
		'https://artifacts.visualstudio.com.example.com/A6fcc92e5-73a7-4f88-8d13-d9045b45fb27/project/_apis/artifact/abc/content',
		'https://artprodcus3.artifacts.visualstudio.com/A00000000-0000-0000-0000-000000000000/project/_apis/artifact/abc/content',
		'file://server/share/CodeAnalysisLogs',
		'not a url',
		'',
	])('Rejected: %s', async url => {
		expect(await fetchedUrls(url)).toEqual([])
	})

	test('FilePath artifacts are not fetched.', async () => {
		expect(await fetchedUrls(`https://dev.azure.com/${mockOrganization}/project/_apis/build/builds/0/artifacts/0`, 'FilePath')).toEqual([])
	})

	test('A failed download does not hide other artifacts.', async () => {
		fetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch'))
		fetchMock.mockResolvedValueOnce({ status: 200, arrayBuffer: async () => new ArrayBuffer(0) })
		jest.spyOn(console, 'error').mockImplementation(() => {})
		const files = await getArtifactsFileEntries(buildClient, '', 0)
		expect(files).toHaveLength(6)
	})

	test('A corrupt entry only skips its own artifact.', async () => {
		const zip = new JSZip()
		zip.file('CodeAnalysisLogs/a.sarif', Array.from({ length: 2000 }, (_, i) => i * i).join(','))
		const corrupt = await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' })
		corrupt.fill(0xff, 300, 310) // Inside the compressed data, after the local file headers.
		fetchMock.mockResolvedValueOnce({ status: 200, arrayBuffer: async () => corrupt })
		jest.spyOn(console, 'error').mockImplementation(() => {})
		const files = await getArtifactsFileEntries(buildClient, '', 0)
		expect(files).toHaveLength(7)
		await expect(Promise.all(files.map(f => f.contentsPromise))).resolves.toHaveLength(7)
	})

	test.each([
		['browser opaque redirect', { type: 'opaqueredirect', status: 0, headers: new Map() }],
		['302 with Location', { status: 302, headers: new Map([['location', '/other/project/_apis/build/builds/0/artifacts']]) }],
	])('Redirects are not followed with the token (%s).', async (_name, redirect) => {
		const url = `https://dev.azure.com/${mockOrganization}/project/_apis/build/builds/0/artifacts/0`
		fetchMock.mockResolvedValueOnce(redirect as any)
		expect(await fetchedUrls(url)).toEqual([url])
		expect(fetchMock.mock.calls[0][1]).toMatchObject({ redirect: 'manual' })
	})
})
