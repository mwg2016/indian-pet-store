import { describe, expect, it } from "vitest";
import { descriptionBlocks } from "../../src/web/store/productInfo";

describe("descriptionBlocks", () => {
  it("splits an imported description into headings and paragraphs", () => {
    const text = [
      "What Is Drools Adult Veg Dry Food for Dogs?",
      "A vegetarian dry food for adult dogs.",
      "",
      "Key Features: What's In It?",
      "• Plant-based recipe",
      "• Complete nutrition",
      "",
      "How to use:",
      "Follow the feeding guide on the pack.",
      "",
      "Product Information",
      "Country of Origin: India",
      "Shelf Life: 24 Months",
    ].join("\n");
    expect(descriptionBlocks(text)).toEqual([
      { heading: true, text: "What Is Drools Adult Veg Dry Food for Dogs?" },
      { heading: false, text: "A vegetarian dry food for adult dogs." },
      { heading: true, text: "Key Features: What's In It?" },
      { heading: false, text: "• Plant-based recipe\n• Complete nutrition" },
      { heading: true, text: "How to use" },
      { heading: false, text: "Follow the feeding guide on the pack." },
      { heading: true, text: "Product Information" },
      { heading: false, text: "Country of Origin: India\nShelf Life: 24 Months" },
    ]);
  });

  it("keeps sentences, key-value lines and last lines as text", () => {
    expect(descriptionBlocks("Worex Tablet is a veterinary tablet. Use it only as your vet advises.\n\nBrand: Generic\nForm: Tablet\n\nDay 7: 100% new food")).toEqual([
      { heading: false, text: "Worex Tablet is a veterinary tablet. Use it only as your vet advises." },
      { heading: false, text: "Brand: Generic\nForm: Tablet" },
      { heading: false, text: "Day 7: 100% new food" },
    ]);
  });

  it("gives nothing for an empty description", () => {
    expect(descriptionBlocks(null)).toEqual([]);
    expect(descriptionBlocks("  \n \n")).toEqual([]);
  });
});
