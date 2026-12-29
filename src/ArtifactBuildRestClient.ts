import { BuildRestClient } from 'azure-devops-extension-api/Build'
import { getAccessToken, getHost } from 'azure-devops-extension-sdk';

export type ArtifactBuildRestClient = Pick<BuildRestClient, 'getArtifacts'>

// Only send the user's access token to this organization's Azure DevOps URLs.
export function isOrganizationUrl(url: string, organization: string, collectionId: string): boolean {
    if (!url || !organization || !collectionId) return false;

    let parsed: URL;
    try {
        parsed = new URL(url);
    } catch {
        return false;
    }
    if (parsed.protocol !== 'https:') return false;

    const host = parsed.host;
    const path = parsed.pathname.toLowerCase();
    const org = organization.toLowerCase();
    return host === 'dev.azure.com' && path.startsWith(`/${org}/`)
        || host === `${org}.visualstudio.com`
        || host.endsWith('.artifacts.visualstudio.com') && path.startsWith(`/a${collectionId.toLowerCase()}/`); // Pipeline Artifacts
}

export async function getArtifactContentZip(downloadUrl: string): Promise<ArrayBuffer> {
    const { name, id } = getHost();
    if (!isOrganizationUrl(downloadUrl, name, id)) return;

    const accessToken = await getAccessToken();    
    const acceptType = "application/zip";
    const acceptHeaderValue = `${acceptType};excludeUrls=true;enumsAsNumbers=true;msDateFormat=true;noArrayWrap=true`;
    
    const headers = new Headers();
    headers.append("Accept", acceptHeaderValue);
    headers.append("Authorization", "Bearer " + accessToken);
    headers.append("Content-Type", "application/zip");
    headers.append("X-VSS-ReauthenticationAction", "Suppress");

    const options: RequestInit = {
        method: "GET",
        mode: "cors",
        credentials: "same-origin",
        headers: headers
    };
    const response = await fetch(downloadUrl, options);

    if (response.status === 302) {
        const redirectUrl = response.headers['location'] as string;
        return await getArtifactContentZip(redirectUrl);
    } else if (response.status === undefined || response.status < 200 || response.status >= 300) {
        return;
    }

    return response.arrayBuffer();
}
