(function (global) {
    function toNumber(value) {
        var parsed = Number(value);
        return Number.isFinite(parsed) ? parsed : null;
    }

    function roundSecondaryPrice(value) {
        var amount = toNumber(value);
        if (amount === null || amount <= 0) return amount === null ? null : 0;
        var step = amount >= 100000 ? 1000 : (amount >= 1000 ? 500 : (amount >= 100 ? 50 : (amount >= 10 ? 5 : 1)));
        return Math.round(amount / step) * step;
    }

    function getSecondaryPrice(primaryPrice, exchangeRate) {
        var price = toNumber(primaryPrice);
        var rate = toNumber(exchangeRate);
        if (price === null || rate === null || rate <= 0) return null;
        return roundSecondaryPrice(price * rate);
    }

    function getPrimaryPriceFromInput(inputValue, originalPrimaryPrice, inputIsSecondary, exchangeRate) {
        var input = toNumber(inputValue);
        var original = toNumber(originalPrimaryPrice);
        var rate = toNumber(exchangeRate);
        if (input === null || rate === null || rate <= 0) return null;
        if (original !== null) {
            var secondary = getSecondaryPrice(original, rate);
            var unchangedValues = inputIsSecondary ? [secondary] : [original, secondary / rate];
            if (unchangedValues.some(function(value) { return value !== null && Math.abs(input - value) < 0.005; })) {
                return original;
            }
        }
        return inputIsSecondary ? input / rate : input;
    }

    var api = {
        roundSecondaryPrice: roundSecondaryPrice,
        getSecondaryPrice: getSecondaryPrice,
        getPrimaryPriceFromInput: getPrimaryPriceFromInput
    };

    if (typeof module !== 'undefined' && module.exports) {
        module.exports = api;
    }

    global.PriceHelpers = api;
})(typeof window !== 'undefined' ? window : globalThis);
