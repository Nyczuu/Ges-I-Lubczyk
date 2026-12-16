using AwesomeAssertions;
using Nop.Core.Domain.Localization;
using Nop.Web.Framework.Migrations.UpgradeTo500;
using NUnit.Framework;

namespace Nop.Tests.Nop.Web.Framework.Tests.Migrations;

[TestFixture]
public class ContentPluginPublicWidgetTitleLocalizationMigrationTests
{
    [Test]
    public void LanguageWithMatchingUniqueSeoCodeIsIncludedWithEveryConfiguredKey()
    {
        var languages = new List<Language>
        {
            new() { Id = 1, UniqueSeoCode = "pl" }
        };
        var valuesByTwoLetterCode = new Dictionary<string, IDictionary<string, string>>
        {
            ["pl"] = new Dictionary<string, string>
            {
                ["Plugins.Misc.Ingredients.PublicWidget.Title"] = "Polish ingredients title",
                ["Plugins.Misc.ServingSuggestions.PublicWidget.Title"] = "Polish serving suggestion title"
            }
        };

        var result = ContentPluginPublicWidgetTitleLocalizationMigration.ResolveResourcesToSeed(languages, valuesByTwoLetterCode);

        result.Should().HaveCount(2);
        result.Should().Contain((1, "Plugins.Misc.Ingredients.PublicWidget.Title", "Polish ingredients title"));
        result.Should().Contain((1, "Plugins.Misc.ServingSuggestions.PublicWidget.Title", "Polish serving suggestion title"));
    }

    [Test]
    public void LanguageWithNoMatchingUniqueSeoCodeIsExcludedRatherThanDefaulted()
    {
        var languages = new List<Language>
        {
            new() { Id = 1, UniqueSeoCode = "pl" },
            new() { Id = 2, UniqueSeoCode = "de" }
        };
        var valuesByTwoLetterCode = new Dictionary<string, IDictionary<string, string>>
        {
            ["pl"] = new Dictionary<string, string>
            {
                ["Plugins.Misc.Ingredients.PublicWidget.Title"] = "Polish ingredients title"
            }
        };

        var result = ContentPluginPublicWidgetTitleLocalizationMigration.ResolveResourcesToSeed(languages, valuesByTwoLetterCode);

        result.Should().ContainSingle();
        result.Should().NotContain(entry => entry.languageId == 2);
    }

    [Test]
    public void MultipleLanguagesEachResolveTheirOwnCopy()
    {
        var languages = new List<Language>
        {
            new() { Id = 1, UniqueSeoCode = "pl" },
            new() { Id = 2, UniqueSeoCode = "en" }
        };
        var valuesByTwoLetterCode = new Dictionary<string, IDictionary<string, string>>
        {
            ["pl"] = new Dictionary<string, string>
            {
                ["Plugins.Misc.Ingredients.PublicWidget.Title"] = "Polish ingredients title"
            },
            ["en"] = new Dictionary<string, string>
            {
                ["Plugins.Misc.Ingredients.PublicWidget.Title"] = "English ingredients title"
            }
        };

        var result = ContentPluginPublicWidgetTitleLocalizationMigration.ResolveResourcesToSeed(languages, valuesByTwoLetterCode);

        result.Should().HaveCount(2);
        result.Should().Contain((1, "Plugins.Misc.Ingredients.PublicWidget.Title", "Polish ingredients title"));
        result.Should().Contain((2, "Plugins.Misc.Ingredients.PublicWidget.Title", "English ingredients title"));
    }

    [Test]
    public void EmptyLanguageListReturnsEmptyResult()
    {
        var languages = new List<Language>();
        var valuesByTwoLetterCode = new Dictionary<string, IDictionary<string, string>>
        {
            ["pl"] = new Dictionary<string, string>
            {
                ["Plugins.Misc.Ingredients.PublicWidget.Title"] = "Polish ingredients title"
            }
        };

        var result = ContentPluginPublicWidgetTitleLocalizationMigration.ResolveResourcesToSeed(languages, valuesByTwoLetterCode);

        result.Should().BeEmpty();
    }
}
