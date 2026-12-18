import pin from '../../contract/gannet-contract.pin.json' with { type: 'json' };

export const load = () => ({
	contract: { version: pin.version, commit: pin.source.commit, reviewed: pin.reviewed, pullRequests: pin.source.pull_requests }
});
