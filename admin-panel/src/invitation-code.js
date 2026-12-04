function secureRandomIndex(size) {
    const bytes = new Uint8Array(1);
    const acceptedLimit = Math.floor(256 / size) * size;
    do {
        crypto.getRandomValues(bytes);
    } while (bytes[0] >= acceptedLimit);
    return bytes[0] % size;
}

export function createInvitationCode() {
    const letter = String.fromCharCode(65 + secureRandomIndex(26));
    const digits = Array.from({ length: 6 }, () => secureRandomIndex(10)).join('');
    return `${letter}${digits}`;
}
